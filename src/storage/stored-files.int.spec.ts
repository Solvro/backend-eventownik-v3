import { randomUUID } from "node:crypto";
import { PrismaService } from "src/prisma/prisma.service";

import { Test } from "@nestjs/testing";

import { StorageService } from "./storage.service";
import { StoredFilesService } from "./stored-files.service";
import type { UploadStoredFileInput } from "./stored-files.service";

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
});
