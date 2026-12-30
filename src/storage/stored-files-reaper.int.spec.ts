import { randomUUID } from "node:crypto";
import type { Prisma, StoredFile } from "src/generated/prisma/client";
import { PrismaService } from "src/prisma/prisma.service";

import { ConflictException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";

import { waitForQueryBlockedBy } from "../../test/wait-for-query-blocked-by";
import { StorageService } from "./storage.service";
import { StoredFilesReaperService } from "./stored-files-reaper.service";
import { StoredFilesService } from "./stored-files.service";

const TTL_HOURS = 24;
const MS_PER_HOUR = 3_600_000;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * MS_PER_HOUR);

/** Every run is limited to this bucket, so rows of parallel suites are never touched */
const bucket = `test-${randomUUID()}`;

/** Keys of the objects in the fake bucket */
const objects = new Set<string>();
// eslint-disable-next-line @typescript-eslint/require-await
const removeObject = async (_bucket: string, key: string) => {
  objects.delete(key);
  return true;
};
const storage = { tryDelete: jest.fn(removeObject) };

function keysOf({ key, thumbnailKey }: StoredFile) {
  return thumbnailKey === null ? [key] : [key, thumbnailKey];
}

function failDeletionOf(failingKey: string | null) {
  storage.tryDelete.mockImplementation(async (bucketName, key) =>
    key === failingKey ? false : removeObject(bucketName, key),
  );
}

describe("StoredFilesReaperService (integration)", () => {
  let reaper: StoredFilesReaperService;
  let service: StoredFilesService;
  let prisma: PrismaService;

  const createdEventUuids: string[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        StoredFilesReaperService,
        StoredFilesService,
        PrismaService,
        { provide: StorageService, useValue: storage },
        { provide: ConfigService, useValue: { getOrThrow: () => TTL_HOURS } },
      ],
    }).compile();

    reaper = module.get(StoredFilesReaperService);
    service = module.get(StoredFilesService);
    prisma = module.get(PrismaService);
  });

  afterEach(async () => {
    storage.tryDelete.mockReset().mockImplementation(removeObject);
    objects.clear();
    await prisma.storedFile.deleteMany({ where: { bucket } });
  });

  afterAll(async () => {
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await prisma.$disconnect();
  });

  // --- Factories ---

  async function createEvent() {
    const event = await prisma.event.create({
      data: {
        name: "Stored files",
        slug: `stored-files-reaper-int-${randomUUID()}`,
        startDate: new Date("2026-06-01"),
        endDate: new Date("2026-06-02"),
      },
    });
    createdEventUuids.push(event.uuid);
    return event;
  }

  async function createParticipant(eventUuid: string) {
    return prisma.participant.create({
      data: { email: `${randomUUID()}@test.local`, eventUuid },
    });
  }

  async function createFile(
    overrides: Partial<Prisma.StoredFileUncheckedCreateInput> = {},
  ) {
    const file = await prisma.storedFile.create({
      data: {
        bucket,
        key: randomUUID(),
        originalName: "photo.png",
        mimeType: "image/png",
        size: 1,
        usage: "FORM_ATTRIBUTE",
        uploaderType: "ORGANIZER",
        uploaderUuid: randomUUID(),
        eventUuid: randomUUID(),
        ...overrides,
      },
    });
    for (const key of keysOf(file)) {
      objects.add(key);
    }
    return file;
  }

  /** An expired upload together with the call that claims it for its event */
  async function createClaimableExpiredFile() {
    const event = await createEvent();
    const uploaderUuid = randomUUID();
    const file = await createFile({
      createdAt: hoursAgo(TTL_HOURS + 1),
      eventUuid: event.uuid,
      uploaderUuid,
    });
    const claim = async (tx: Prisma.TransactionClient) =>
      service.claim(tx, file.uuid, {
        eventUuid: event.uuid,
        usage: "FORM_ATTRIBUTE",
        uploader: { type: "ORGANIZER", uuid: uploaderUuid },
        owner: { eventUuid: event.uuid },
      });
    return { file, claim };
  }

  async function findRemainingUuids() {
    const rows = await prisma.storedFile.findMany({ where: { bucket } });
    return rows.map((row) => row.uuid).toSorted();
  }

  // --- Tests ---

  it("removes expired unclaimed, released and orphaned files and keeps the rest", async () => {
    const livingEvent = await createEvent();
    const livingParticipant = await createParticipant(livingEvent.uuid);
    const deletedEvent = await createEvent();
    const cascadedParticipant = await createParticipant(deletedEvent.uuid);
    const deletedParticipant = await createParticipant(livingEvent.uuid);

    const old = hoursAgo(TTL_HOURS * 10);
    const claimed = { createdAt: old, claimedAt: old };

    const kept = [
      await createFile({ createdAt: hoursAgo(TTL_HOURS - 1) }),
      await createFile({ ...claimed, ownerEventUuid: livingEvent.uuid }),
      await createFile({
        ...claimed,
        ownerParticipantUuid: livingParticipant.uuid,
      }),
    ];

    await createFile({
      createdAt: hoursAgo(TTL_HOURS + 1),
      thumbnailKey: randomUUID(),
    });
    await createFile({ releasedAt: new Date() });
    await createFile({
      ...claimed,
      releasedAt: new Date(),
      ownerEventUuid: livingEvent.uuid,
    });
    await createFile({ ...claimed, ownerEventUuid: deletedEvent.uuid });
    await createFile({
      ...claimed,
      ownerParticipantUuid: cascadedParticipant.uuid,
    });
    await createFile({
      ...claimed,
      thumbnailKey: randomUUID(),
      ownerParticipantUuid: deletedParticipant.uuid,
    });

    await prisma.event.delete({ where: { uuid: deletedEvent.uuid } });
    await prisma.participant.delete({
      where: { uuid: deletedParticipant.uuid },
    });

    await reaper.reap(bucket);

    expect(await findRemainingUuids()).toEqual(
      kept.map((file) => file.uuid).toSorted(),
    );
    expect([...objects].toSorted()).toEqual(
      kept.flatMap((file) => keysOf(file)).toSorted(),
    );
  });

  it("rejects a claim while the object is being deleted", async () => {
    const { claim } = await createClaimableExpiredFile();
    let claimResults: PromiseSettledResult<StoredFile>[] = [];
    storage.tryDelete.mockImplementationOnce(async (bucketName, key) => {
      claimResults = await Promise.allSettled([prisma.$transaction(claim)]);
      return removeObject(bucketName, key);
    });

    await reaper.reap(bucket);

    expect(claimResults).toEqual([
      { status: "rejected", reason: expect.any(ConflictException) as Error },
    ]);
    expect(await findRemainingUuids()).toEqual([]);
  });

  it("does not delete a file under an uncommitted claim", async () => {
    const { file, claim } = await createClaimableExpiredFile();
    let reaping: Promise<void> | undefined;

    await prisma.$transaction(async (tx) => {
      await claim(tx);
      reaping = reaper.reap(bucket);
      await waitForQueryBlockedBy(prisma, tx);
    });
    await reaping;

    expect(storage.tryDelete).not.toHaveBeenCalled();
    expect(objects.has(file.key)).toBe(true);
    expect(
      await prisma.storedFile.findUnique({ where: { uuid: file.uuid } }),
    ).toMatchObject({
      claimedAt: expect.any(Date) as Date,
      deletionStartedAt: null,
    });
  });

  it("keeps the row until S3 confirms and retries", async () => {
    const failing = await createFile({
      releasedAt: new Date(),
      thumbnailKey: randomUUID(),
    });
    await createFile({ releasedAt: new Date() });
    for (const failingKey of [failing.key, failing.thumbnailKey]) {
      for (const key of keysOf(failing)) {
        objects.add(key);
      }
      failDeletionOf(failingKey);

      await reaper.reap(bucket);

      expect(await findRemainingUuids()).toEqual([failing.uuid]);
      expect([...objects]).toEqual([failingKey]);
    }

    failDeletionOf(null);
    await reaper.reap(bucket);

    expect(await findRemainingUuids()).toEqual([]);
    expect(objects.size).toBe(0);
  });

  it("reaches files behind a full page of failing ones", async () => {
    const files = await Promise.all(
      Array.from({ length: 51 }, async () =>
        createFile({ releasedAt: new Date() }),
      ),
    );
    const [last, ...failing] = files.toSorted((a, b) =>
      b.uuid.localeCompare(a.uuid),
    );
    storage.tryDelete.mockImplementation(async (bucketName, key) =>
      key === last.key ? removeObject(bucketName, key) : false,
    );

    await reaper.reap(bucket);

    expect(await findRemainingUuids()).toEqual(
      failing.map((file) => file.uuid).toSorted(),
    );
  });

  it("finishes a file left marked by an interrupted run", async () => {
    await createFile({ deletionStartedAt: hoursAgo(1) });

    await reaper.reap(bucket);

    expect(await findRemainingUuids()).toEqual([]);
    expect(objects.size).toBe(0);
  });
});
