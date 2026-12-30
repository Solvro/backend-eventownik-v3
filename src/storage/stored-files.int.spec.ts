import { randomUUID } from "node:crypto";
import type { FileUsage, Prisma } from "src/generated/prisma/client";
import { PrismaService } from "src/prisma/prisma.service";

import { ConflictException } from "@nestjs/common";
import { Test } from "@nestjs/testing";

import { waitForQueryBlockedBy } from "../../test/wait-for-query-blocked-by";
import { StorageService } from "./storage.service";
import { StoredFilesService } from "./stored-files.service";
import type {
  ClaimStoredFileInput,
  FileOwner,
  UploadStoredFileInput,
} from "./stored-files.service";

const bucket = `test-${randomUUID()}`;

/** In-memory bucket, so the tests can check which objects are really left */
const objects = new Map<string, Buffer>();
let nextKey = 0;
/* eslint-disable @typescript-eslint/require-await */
const putObject = async (_bucket: string, file: Express.Multer.File) => {
  const key = `upload-${String(nextKey++)}`;
  objects.set(key, file.buffer);
  return key;
};
const storage = {
  upload: jest.fn(putObject),
  delete: jest.fn(async (_bucket: string, key: string) => {
    objects.delete(key);
  }),
};
/* eslint-enable @typescript-eslint/require-await */

function multerFile(originalname: string): Express.Multer.File {
  const buffer = Buffer.from(originalname);
  return {
    originalname,
    mimetype: "image/png",
    size: buffer.length,
    buffer,
  } as Express.Multer.File;
}

describe("StoredFilesService (integration)", () => {
  let service: StoredFilesService;
  let prisma: PrismaService;

  const createdEventUuids: string[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        StoredFilesService,
        PrismaService,
        { provide: StorageService, useValue: storage },
      ],
    }).compile();

    service = module.get(StoredFilesService);
    prisma = module.get(PrismaService);
  });

  afterEach(() => {
    jest.clearAllMocks();
    objects.clear();
  });

  afterAll(async () => {
    await prisma.storedFile.deleteMany({ where: { bucket } });
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await prisma.$disconnect();
  });

  // --- Factories ---

  async function uploadFile(overrides: Partial<UploadStoredFileInput> = {}) {
    return service.upload({
      bucket,
      file: multerFile(`${randomUUID()}.png`),
      usage: "FORM_ATTRIBUTE",
      eventUuid: randomUUID(),
      uploader: { type: "ORGANIZER", uuid: randomUUID() },
      ...overrides,
    });
  }

  async function findRow(uuid: string) {
    return prisma.storedFile.findUniqueOrThrow({ where: { uuid } });
  }

  async function createEvent() {
    const event = await prisma.event.create({
      data: {
        name: "Stored files",
        slug: `stored-files-int-${randomUUID()}`,
        startDate: new Date("2026-06-01"),
        endDate: new Date("2026-06-02"),
      },
    });
    createdEventUuids.push(event.uuid);
    return event;
  }

  async function claimInTransaction(uuid: string, input: ClaimStoredFileInput) {
    return prisma.$transaction(async (tx) => service.claim(tx, uuid, input));
  }

  /** Uploads a file together with the input that claims it for its event */
  async function uploadClaimable(uploader?: UploadStoredFileInput["uploader"]) {
    uploader ??= { type: "ORGANIZER", uuid: randomUUID() };
    const event = await createEvent();
    const file = await uploadFile({ eventUuid: event.uuid, uploader });
    const input: ClaimStoredFileInput = {
      eventUuid: event.uuid,
      usage: "FORM_ATTRIBUTE",
      uploader,
      owner: { eventUuid: event.uuid },
    };
    return { file, input };
  }

  async function releaseInTransaction(uuid: string) {
    await prisma.$transaction(async (tx) => service.release(tx, uuid));
  }

  // --- Tests ---

  describe("upload", () => {
    const organizerUuid = randomUUID();
    const participantUuid = randomUUID();
    const formUuid = randomUUID();

    it.each([
      {
        uploader: { type: "ORGANIZER" as const, uuid: organizerUuid },
        columns: { uploaderUuid: organizerUuid, formUuid: null },
      },
      {
        uploader: { type: "PARTICIPANT" as const, uuid: participantUuid },
        columns: { uploaderUuid: participantUuid, formUuid: null },
      },
      {
        uploader: { type: "ANONYMOUS" as const, formUuid },
        columns: { uploaderUuid: null, formUuid },
      },
    ])(
      "stores an unclaimed row for an uploader of type $uploader.type",
      async ({ uploader, columns }) => {
        const eventUuid = randomUUID();
        const file = multerFile("photo.png");

        const stored = await uploadFile({
          file,
          thumbnail: multerFile("thumbnail.webp"),
          usage: "EMAIL_ATTACHMENT",
          eventUuid,
          uploader,
          sourceIp: "203.0.113.7",
        });

        const row = await findRow(stored.uuid);
        expect(row).toEqual(stored);
        expect(row).toMatchObject({
          bucket,
          originalName: "photo.png",
          mimeType: "image/png",
          size: file.size,
          usage: "EMAIL_ATTACHMENT",
          uploaderType: uploader.type,
          ...columns,
          eventUuid,
          sourceIp: "203.0.113.7",
          ownerEventUuid: null,
          ownerParticipantUuid: null,
          claimedAt: null,
          releasedAt: null,
          deletionStartedAt: null,
        });
        expect(objects.get(row.key)).toBe(file.buffer);
        expect(objects.has(row.thumbnailKey ?? "")).toBe(true);
        expect(objects.size).toBe(2);
      },
    );

    it("removes the objects when saving the row fails", async () => {
      await expect(
        uploadFile({
          thumbnail: multerFile("thumbnail.webp"),
          eventUuid: "not-a-uuid",
        }),
      ).rejects.toThrow();

      expect(storage.upload).toHaveBeenCalledTimes(2);
      expect(objects.size).toBe(0);
    });

    it("removes the main object when the thumbnail upload fails", async () => {
      const eventUuid = randomUUID();
      storage.upload
        .mockImplementationOnce(putObject)
        .mockRejectedValueOnce(new Error("S3 down"));

      await expect(
        uploadFile({ thumbnail: multerFile("thumbnail.webp"), eventUuid }),
      ).rejects.toThrow("S3 down");

      expect(objects.size).toBe(0);
      expect(await prisma.storedFile.count({ where: { eventUuid } })).toBe(0);
    });
  });

  describe("claim", () => {
    it("claims for an event owner and a participant owner", async () => {
      const forEvent = await uploadClaimable();
      const forParticipant = await uploadClaimable();
      const participant = await prisma.participant.create({
        data: {
          email: `${randomUUID()}@test.local`,
          eventUuid: forParticipant.input.eventUuid,
        },
      });

      const claimedByEvent = await claimInTransaction(
        forEvent.file.uuid,
        forEvent.input,
      );
      const claimedByParticipant = await claimInTransaction(
        forParticipant.file.uuid,
        {
          ...forParticipant.input,
          owner: { participantUuid: participant.uuid },
        },
      );

      expect(claimedByEvent).toEqual(await findRow(forEvent.file.uuid));
      expect(claimedByEvent).toMatchObject({
        key: forEvent.file.key,
        claimedAt: expect.any(Date) as Date,
        ownerEventUuid: forEvent.input.eventUuid,
        ownerParticipantUuid: null,
      });
      expect(claimedByParticipant).toMatchObject({
        claimedAt: expect.any(Date) as Date,
        ownerEventUuid: null,
        ownerParticipantUuid: participant.uuid,
      });
    });

    it("does not accept two owners for one file", () => {
      // @ts-expect-error a file has a single owner
      const owner: FileOwner = {
        eventUuid: randomUUID(),
        participantUuid: randomUUID(),
      };

      expect(owner).toBeDefined();
    });

    it("leaves the file unclaimed when the transaction rolls back", async () => {
      const { file, input } = await uploadClaimable();

      await expect(
        prisma.$transaction(async (tx) => {
          await service.claim(tx, file.uuid, input);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");

      expect(await findRow(file.uuid)).toEqual(file);
    });

    const organizer = { type: "ORGANIZER", uuid: randomUUID() } as const;
    const participant = { type: "PARTICIPANT", uuid: randomUUID() } as const;
    const anonymous = { type: "ANONYMOUS", formUuid: randomUUID() } as const;

    it.each<
      [string, UploadStoredFileInput["uploader"], Partial<ClaimStoredFileInput>]
    >([
      ["another event", organizer, { eventUuid: randomUUID() }],
      ["another place of use", organizer, { usage: "EMAIL_ATTACHMENT" }],
      [
        "another uploader type",
        organizer,
        { uploader: { type: "PARTICIPANT", uuid: organizer.uuid } },
      ],
      [
        "another organizer",
        organizer,
        { uploader: { ...organizer, uuid: randomUUID() } },
      ],
      [
        "another participant",
        participant,
        { uploader: { ...participant, uuid: randomUUID() } },
      ],
      [
        "another form",
        anonymous,
        { uploader: { ...anonymous, formUuid: randomUUID() } },
      ],
    ])("rejects a claim for %s with 409", async (_case, uploader, mismatch) => {
      const { file, input } = await uploadClaimable(uploader);

      await expect(
        claimInTransaction(file.uuid, { ...input, ...mismatch }),
      ).rejects.toThrow(ConflictException);

      expect(await findRow(file.uuid)).toEqual(file);
    });

    it.each(["claimedAt", "releasedAt", "deletionStartedAt"])(
      "rejects a claim of a file with %s set with 409",
      async (column) => {
        const { file, input } = await uploadClaimable();
        await prisma.storedFile.update({
          where: { uuid: file.uuid },
          data: { [column]: new Date() },
        });

        await expect(claimInTransaction(file.uuid, input)).rejects.toThrow(
          ConflictException,
        );

        expect(await findRow(file.uuid)).toMatchObject({
          ownerEventUuid: null,
        });
      },
    );

    it("matches anonymous uploads by form, ignoring the stored address", async () => {
      const event = await createEvent();
      const file = await uploadFile({
        eventUuid: event.uuid,
        uploader: anonymous,
        sourceIp: "203.0.113.7",
      });

      await expect(
        claimInTransaction(file.uuid, {
          eventUuid: event.uuid,
          usage: "FORM_ATTRIBUTE",
          uploader: anonymous,
          owner: { eventUuid: event.uuid },
        }),
      ).resolves.toMatchObject({ uuid: file.uuid, sourceIp: "203.0.113.7" });
    });

    it("lets exactly one of two concurrent claims win", async () => {
      const { file, input } = await uploadClaimable();
      let second: Promise<PromiseSettledResult<unknown>[]> | undefined;

      await prisma.$transaction(async (tx) => {
        await service.claim(tx, file.uuid, input);
        second = Promise.allSettled([claimInTransaction(file.uuid, input)]);
        await waitForQueryBlockedBy(prisma, tx);
      });

      expect(await second).toEqual([
        { status: "rejected", reason: expect.any(ConflictException) as Error },
      ]);
    });
  });

  describe("release", () => {
    it("only marks the file", async () => {
      const { file, input } = await uploadClaimable();
      const claimed = await claimInTransaction(file.uuid, input);

      await releaseInTransaction(file.uuid);
      const released = await findRow(file.uuid);
      await releaseInTransaction(file.uuid);

      expect(released).toEqual({
        ...claimed,
        releasedAt: expect.any(Date) as Date,
      });
      expect(await findRow(file.uuid)).toEqual(released);
      expect(storage.delete).not.toHaveBeenCalled();
      expect(objects.has(file.key)).toBe(true);
    });

    it("rolls back with the transaction", async () => {
      const { file } = await uploadClaimable();

      await expect(
        prisma.$transaction(async (tx) => {
          await service.release(tx, file.uuid);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");

      expect(await findRow(file.uuid)).toEqual(file);
    });
  });

  describe("missing values from untyped callers", () => {
    const missing = undefined as unknown as string;
    const queries = {
      updateMany: jest.fn(),
      updateManyAndReturn: jest.fn().mockResolvedValue([]),
    };
    const tx = { storedFile: queries } as unknown as Prisma.TransactionClient;
    const input: ClaimStoredFileInput = {
      eventUuid: randomUUID(),
      usage: "FORM_ATTRIBUTE",
      uploader: { type: "ORGANIZER", uuid: randomUUID() },
      owner: { eventUuid: randomUUID() },
    };

    function expectNoQuery() {
      expect(queries.updateMany).not.toHaveBeenCalled();
      expect(queries.updateManyAndReturn).not.toHaveBeenCalled();
    }

    it.each([missing, "ADMIN"])(
      "refuses to claim for the uploader type %s",
      async (type) => {
        const uploader = { type: type as "ORGANIZER", uuid: randomUUID() };

        await expect(
          service.claim(tx, randomUUID(), { ...input, uploader }),
        ).rejects.toThrow("Unknown uploader type");

        expectNoQuery();
      },
    );

    it("refuses to release without a file uuid", async () => {
      await expect(service.release(tx, missing)).rejects.toThrow(
        "Missing fileUuid",
      );

      expectNoQuery();
    });

    it("refuses to claim without a file uuid", async () => {
      await expect(service.claim(tx, missing, input)).rejects.toThrow(
        "Missing fileUuid",
      );

      expectNoQuery();
    });

    it.each<[string, Partial<ClaimStoredFileInput>]>([
      ["eventUuid", { eventUuid: missing }],
      ["usage", { usage: missing as FileUsage }],
      ["uploaderUuid", { uploader: { type: "ORGANIZER", uuid: missing } }],
      ["uploaderUuid", { uploader: { type: "PARTICIPANT", uuid: missing } }],
      ["formUuid", { uploader: { type: "ANONYMOUS", formUuid: missing } }],
      ["ownerEventUuid", { owner: { eventUuid: missing } }],
      ["ownerParticipantUuid", { owner: { participantUuid: missing } }],
      [
        "ownerParticipantUuid",
        { owner: { participantUuid: null as unknown as string } },
      ],
    ])("refuses to claim without %s", async (name, broken) => {
      await expect(
        service.claim(tx, randomUUID(), { ...input, ...broken }),
      ).rejects.toThrow(`Missing ${name}`);

      expectNoQuery();
    });
  });
});
