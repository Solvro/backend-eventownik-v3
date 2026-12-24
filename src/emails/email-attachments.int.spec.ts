import { MailerService } from "@nestjs-modules/mailer";
import { AuditLogService } from "src/audit-log/audit-log.service";
import type { AuditActor } from "src/audit-log/audit-log.types";
import { JwtAuthGuard } from "src/auth/jwt-auth.guard";
import { PermissionsGuard } from "src/auth/permissions.guard";
import { LogTrigger } from "src/generated/prisma/client";
import { EmailTrigger } from "src/generated/prisma/enums";
import { PrismaService } from "src/prisma/prisma.service";
import { StorageService } from "src/storage/storage.service";
import request from "supertest";
import type { App } from "supertest/types";

import { getQueueToken } from "@nestjs/bullmq";
import { BadRequestException } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { MulterModule } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";

import type { EmailAttachmentUploadResponseDto } from "./dto/email-attachment-upload-response.dto";
import { EmailAttachmentsReaperService } from "./email-attachments-reaper.service";
import { EmailAttachmentsService } from "./email-attachments.service";
import { EmailContentParserService } from "./email-content-parser.service";
import { EmailDeliveryService } from "./email-delivery.service";
import { EmailTemplatesService } from "./email-templates.service";
import { EMAIL_QUEUE_NAME } from "./emails.constants";
import { EmailsController } from "./emails.controller";
import { createAttachmentMulterOptions } from "./utils/attachment-multer-options";

const ACTOR: AuditActor = {
  type: LogTrigger.ADMIN,
  uuid: "00000000-0000-4000-8000-0000000000aa",
  name: "Test Admin",
};
const UNKNOWN_UUID = "00000000-0000-4000-8000-000000000000";
const MS_PER_HOUR = 3_600_000;
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");

const ofSize = (size: number) =>
  Buffer.concat([PDF, Buffer.alloc(size - PDF.length, " ")]);
const hoursAgo = (hours: number) => new Date(Date.now() - hours * MS_PER_HOUR);

const config: Record<string, string | number> = {
  S3_BUCKET_EMAIL_ATTACHMENTS: "email-attachments",
  EMAIL_ATTACHMENT_MAX_FILE_SIZE: 100,
  EMAIL_ATTACHMENT_MAX_TOTAL_SIZE: 150,
  EMAIL_ATTACHMENT_MAX_COUNT: 3,
  EMAIL_ATTACHMENT_ALLOWED_MIME: "application/pdf, image/png",
  EMAIL_ATTACHMENT_TTL_HOURS: 24,
  FRONTEND_URL: "http://localhost:3000",
  SMTP_FROM: "test@example.com",
};
const configService = {
  get: (key: string) => config[key],
  getOrThrow: (key: string) => config[key],
};

/** In-memory bucket, so the tests can check which files are really left */
const files = new Map<string, Buffer>();
let nextKey = 0;
/* eslint-disable @typescript-eslint/require-await */
const storage = {
  upload: jest.fn(async (_bucket: string, file: Express.Multer.File) => {
    const key = `upload-${String(nextKey++)}`;
    files.set(key, file.buffer);
    return key;
  }),
  copy: jest.fn(async (_bucket: string, sourceKey: string) => {
    const source = files.get(sourceKey);
    if (source === undefined) {
      throw new Error("NoSuchKey");
    }
    const key = `copy-${String(nextKey++)}`;
    files.set(key, source);
    return key;
  }),
  download: jest.fn(async (_bucket: string, key: string) => {
    const file = files.get(key);
    if (file === undefined) {
      throw new Error("NoSuchKey");
    }
    return file;
  }),
  delete: jest.fn(async (_bucket: string, key: string) => {
    files.delete(key);
  }),
};
/* eslint-enable @typescript-eslint/require-await */

describe("Email attachments (integration)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let templates: EmailTemplatesService;
  let delivery: EmailDeliveryService;
  let reaper: EmailAttachmentsReaperService;

  const sendMail = jest.fn();
  const createdEventUuids: string[] = [];
  // Attachments that were never claimed do not cascade with the event
  const createdAttachmentUuids: string[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        MulterModule.registerAsync({
          useFactory: () =>
            createAttachmentMulterOptions(
              configService as unknown as ConfigService,
            ),
        }),
      ],
      controllers: [EmailsController],
      providers: [
        EmailTemplatesService,
        EmailAttachmentsService,
        EmailAttachmentsReaperService,
        EmailDeliveryService,
        EmailContentParserService,
        AuditLogService,
        PrismaService,
        { provide: StorageService, useValue: storage },
        { provide: ConfigService, useValue: configService },
        { provide: MailerService, useValue: { sendMail } },
        { provide: getQueueToken(EMAIL_QUEUE_NAME), useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = module.createNestApplication();
    await app.init();
    prisma = module.get(PrismaService);
    templates = module.get(EmailTemplatesService);
    delivery = module.get(EmailDeliveryService);
    reaper = module.get(EmailAttachmentsReaperService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await prisma.emailAttachment.deleteMany({
      where: { uuid: { in: createdAttachmentUuids } },
    });
    await app.close();
    await prisma.$disconnect();
  });

  // --- Factories ---

  async function createEvent() {
    const event = await prisma.event.create({
      data: {
        name: "Attachments",
        slug: `email-attachments-int-${String(Date.now())}-${Math.random().toString(36).slice(2)}`,
        startDate: new Date("2026-06-01"),
        endDate: new Date("2026-06-02"),
      },
    });
    createdEventUuids.push(event.uuid);
    return event;
  }

  async function createAttachment(
    overrides: Partial<{
      originalName: string;
      size: number;
      createdAt: Date;
    }> = {},
  ) {
    const fileKey = `factory-${String(nextKey++)}`;
    files.set(fileKey, Buffer.from(fileKey));
    const attachment = await prisma.emailAttachment.create({
      data: {
        fileKey,
        originalName: "file.pdf",
        mimeType: "application/pdf",
        size: 10,
        ...overrides,
      },
    });
    createdAttachmentUuids.push(attachment.uuid);
    return attachment;
  }

  async function createTemplate(eventUuid: string, attachmentIds?: string[]) {
    return templates.create(
      eventUuid,
      {
        name: "Email",
        content: "<p>Hi</p>",
        trigger: EmailTrigger.MANUAL,
        attachmentIds,
      },
      ACTOR,
    );
  }

  const findRow = async (uuid: string) =>
    prisma.emailAttachment.findUnique({ where: { uuid } });

  const upload = (eventUuid: string, content: Buffer, filename: string) =>
    request(app.getHttpServer())
      .post(`/events/${eventUuid}/emails/attachments`)
      .attach("file", content, { filename, contentType: "application/pdf" });

  const removeUnclaimed = (eventUuid: string, uuid: string) =>
    request(app.getHttpServer()).delete(
      `/events/${eventUuid}/emails/attachments/${uuid}`,
    );

  // --- Tests ---

  describe("upload", () => {
    it("stores an unclaimed attachment and keeps Polish characters in its name", async () => {
      const event = await createEvent();

      const response = await upload(event.uuid, PDF, "załącznik.pdf");

      expect(response.status).toBe(201);
      const body = response.body as EmailAttachmentUploadResponseDto;
      createdAttachmentUuids.push(body.attachmentToken);
      const row = await findRow(body.attachmentToken);
      expect(row).toMatchObject({
        originalName: "załącznik.pdf",
        mimeType: "application/pdf",
        size: PDF.length,
        emailUuid: null,
        claimedAt: null,
      });
      expect(files.get(row?.fileKey ?? "")).toEqual(PDF);
      expect(body.expiresAt).toBe(
        (row?.createdAt.getTime() ?? 0) + 24 * MS_PER_HOUR,
      );
    });

    it("accepts a file of exactly the maximum size and rejects a larger one", async () => {
      const event = await createEvent();

      const accepted = await upload(event.uuid, ofSize(100), "max.pdf");
      const slightlyLarger = await upload(event.uuid, ofSize(101), "big.pdf");
      const muchLarger = await upload(event.uuid, ofSize(5000), "big.pdf");

      expect(accepted.status).toBe(201);
      createdAttachmentUuids.push(
        (accepted.body as EmailAttachmentUploadResponseDto).attachmentToken,
      );
      expect(slightlyLarger.status).toBe(413);
      expect(muchLarger.status).toBe(413);
    });

    it("rejects a missing file, faked content and an unknown event", async () => {
      const event = await createEvent();

      const missing = await request(app.getHttpServer()).post(
        `/events/${event.uuid}/emails/attachments`,
      );
      const faked = await upload(event.uuid, Buffer.from("MZ"), "fake.pdf");
      const unknownEvent = await upload(UNKNOWN_UUID, PDF, "file.pdf");

      expect(missing.status).toBe(400);
      expect(faked.status).toBe(400);
      expect(unknownEvent.status).toBe(404);
      expect(storage.upload).not.toHaveBeenCalled();
    });
  });

  describe("delete of an unclaimed attachment", () => {
    it("removes the row and the file", async () => {
      const event = await createEvent();
      const attachment = await createAttachment();

      const response = await removeUnclaimed(event.uuid, attachment.uuid);

      expect(response.status).toBe(204);
      expect(await findRow(attachment.uuid)).toBeNull();
      expect(files.has(attachment.fileKey)).toBe(false);
    });

    it("refuses a claimed or unknown attachment", async () => {
      const event = await createEvent();
      const attachment = await createAttachment();
      await createTemplate(event.uuid, [attachment.uuid]);

      const claimed = await removeUnclaimed(event.uuid, attachment.uuid);
      const unknown = await removeUnclaimed(event.uuid, UNKNOWN_UUID);

      expect(claimed.status).toBe(409);
      expect(unknown.status).toBe(404);
      expect(files.has(attachment.fileKey)).toBe(true);
    });
  });

  describe("claiming", () => {
    it("claims attachments of a new template and logs them", async () => {
      const event = await createEvent();
      const attachment = await createAttachment({ originalName: "map.pdf" });

      const template = await createTemplate(event.uuid, [attachment.uuid]);

      const expected = [
        {
          id: attachment.uuid,
          name: "map.pdf",
          mimeType: "application/pdf",
          size: 10,
        },
      ];
      expect(template.attachments).toEqual(expected);
      const found = await templates.findOne(event.uuid, template.id);
      expect(found.attachments).toEqual(expected);
      const row = await findRow(attachment.uuid);
      expect(row?.emailUuid).toBe(template.id);
      expect(row?.claimedAt).not.toBeNull();

      const log = await prisma.auditLog.findFirst({
        where: { eventUuid: event.uuid, action: "email_template.created" },
      });
      expect(log).toMatchObject({
        actorUuid: ACTOR.uuid,
        entityUuid: template.id,
      });
      expect(log?.changes).toContainEqual({
        kind: "list",
        field: "attachments",
        added: [{ uuid: attachment.uuid, name: "map.pdf" }],
        removed: [],
      });
      expect(JSON.stringify(log?.changes)).not.toContain(attachment.fileKey);
    });

    it("rejects unknown and already claimed attachments without saving the template", async () => {
      const event = await createEvent();
      const claimed = await createAttachment();
      await createTemplate(event.uuid, [claimed.uuid]);

      await expect(createTemplate(event.uuid, [UNKNOWN_UUID])).rejects.toThrow(
        BadRequestException,
      );
      await expect(createTemplate(event.uuid, [claimed.uuid])).rejects.toThrow(
        BadRequestException,
      );
      expect(
        await prisma.emailTemplate.count({ where: { eventUuid: event.uuid } }),
      ).toBe(1);
    });

    it("rejects too many attachments and a too large total size", async () => {
      const event = await createEvent();
      const small = await Promise.all(
        Array.from({ length: 4 }, async () => createAttachment()),
      );
      const large = await Promise.all(
        [80, 80].map(async (size) => createAttachment({ size })),
      );

      await expect(
        createTemplate(
          event.uuid,
          small.map(({ uuid }) => uuid),
        ),
      ).rejects.toThrow("at most 3");
      await expect(
        createTemplate(
          event.uuid,
          large.map(({ uuid }) => uuid),
        ),
      ).rejects.toThrow("Total size");
      const row = await findRow(large[0].uuid);
      expect(row?.claimedAt).toBeNull();
    });

    it("lets only one of two templates claim the same attachment", async () => {
      const event = await createEvent();
      const attachment = await createAttachment();

      const results = await Promise.allSettled([
        createTemplate(event.uuid, [attachment.uuid]),
        createTemplate(event.uuid, [attachment.uuid]),
      ]);

      expect(results.map(({ status }) => status).toSorted()).toEqual([
        "fulfilled",
        "rejected",
      ]);
    });
  });

  describe("update", () => {
    it("adds new attachments and deletes the ones left out", async () => {
      const event = await createEvent();
      const [kept, dropped, added] = await Promise.all([
        createAttachment(),
        createAttachment({ originalName: "old.pdf" }),
        createAttachment({ originalName: "new.pdf" }),
      ]);
      const template = await createTemplate(event.uuid, [
        kept.uuid,
        dropped.uuid,
      ]);

      const updated = await templates.update(
        event.uuid,
        template.id,
        { attachmentIds: [kept.uuid, added.uuid] },
        ACTOR,
      );

      expect(updated.attachments.map(({ id }) => id).toSorted()).toEqual(
        [kept.uuid, added.uuid].toSorted(),
      );
      expect(await findRow(dropped.uuid)).toBeNull();
      expect(files.has(dropped.fileKey)).toBe(false);
      expect(files.has(kept.fileKey)).toBe(true);

      const log = await prisma.auditLog.findFirst({
        where: { eventUuid: event.uuid, action: "email_template.updated" },
      });
      expect(log?.changes).toEqual([
        {
          kind: "list",
          field: "attachments",
          added: [{ uuid: added.uuid, name: "new.pdf" }],
          removed: [{ uuid: dropped.uuid, name: "old.pdf" }],
        },
      ]);
    });

    it("keeps attachments when the field is omitted and removes all for an empty list", async () => {
      const event = await createEvent();
      const attachment = await createAttachment();
      const template = await createTemplate(event.uuid, [attachment.uuid]);

      const renamed = await templates.update(
        event.uuid,
        template.id,
        { name: "Renamed" },
        ACTOR,
      );
      expect(renamed.attachments).toHaveLength(1);

      const cleared = await templates.update(
        event.uuid,
        template.id,
        { attachmentIds: [] },
        ACTOR,
      );
      expect(cleared.attachments).toEqual([]);
      expect(files.has(attachment.fileKey)).toBe(false);
    });

    it("runs concurrent changes of attachments one after another", async () => {
      const event = await createEvent();
      const [first, second] = await Promise.all([
        createAttachment(),
        createAttachment(),
      ]);
      const template = await createTemplate(event.uuid);

      await Promise.all(
        [first, second].map(async ({ uuid }) =>
          templates.update(
            event.uuid,
            template.id,
            { attachmentIds: [uuid] },
            ACTOR,
          ),
        ),
      );

      const found = await templates.findOne(event.uuid, template.id);
      expect(found.attachments).toHaveLength(1);
      expect(
        [first, second].filter(({ fileKey }) => files.has(fileKey)),
      ).toHaveLength(1);
      expect(found.updatedAt).not.toBe(template.updatedAt);
    });

    it("does not lose any file when the update is rolled back", async () => {
      const event = await createEvent();
      const attachment = await createAttachment();
      const template = await createTemplate(event.uuid, [attachment.uuid]);

      await expect(
        templates.update(
          event.uuid,
          template.id,
          { attachmentIds: [UNKNOWN_UUID] },
          ACTOR,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(await findRow(attachment.uuid)).not.toBeNull();
      expect(files.has(attachment.fileKey)).toBe(true);
    });
  });

  describe("duplicate and remove", () => {
    it("gives the duplicate its own file, which survives removing the original", async () => {
      const event = await createEvent();
      const attachment = await createAttachment();
      const template = await createTemplate(event.uuid, [attachment.uuid]);

      const duplicate = await templates.duplicate(
        event.uuid,
        template.id,
        {},
        ACTOR,
      );
      await templates.remove(event.uuid, template.id, ACTOR);

      expect(await findRow(attachment.uuid)).toBeNull();
      expect(files.has(attachment.fileKey)).toBe(false);
      expect(duplicate.attachments).toHaveLength(1);
      const copy = await findRow(duplicate.attachments[0].id);
      expect(copy?.fileKey).not.toBe(attachment.fileKey);
      expect(files.get(copy?.fileKey ?? "")).toEqual(
        Buffer.from(attachment.fileKey),
      );
    });

    it("deletes the copied files when the duplicate cannot be saved", async () => {
      const event = await createEvent();
      const attachment = await createAttachment();
      const template = await createTemplate(event.uuid, [attachment.uuid]);
      const filesBefore = files.size;
      const transaction = jest
        .spyOn(prisma, "$transaction")
        .mockRejectedValueOnce(new Error("Database is down"));

      await expect(
        templates.duplicate(event.uuid, template.id, {}, ACTOR),
      ).rejects.toThrow("Database is down");

      transaction.mockRestore();
      expect(storage.copy).toHaveBeenCalledTimes(1);
      expect(files.size).toBe(filesBefore);
    });
  });

  describe("sending", () => {
    it("attaches the files to participant and test emails", async () => {
      const event = await createEvent();
      const attachment = await createAttachment({ originalName: "map.pdf" });
      const template = await createTemplate(event.uuid, [attachment.uuid]);
      const participant = await prisma.participant.create({
        data: { email: "a@attachments-int.local", eventUuid: event.uuid },
      });

      await delivery.deliverEmailToParticipants(
        template.id,
        participant.uuid,
        UNKNOWN_UUID,
      );
      await delivery.sendTestEmail(
        event.uuid,
        template.id,
        "organizer@attachments-int.local",
      );

      const expected = expect.objectContaining({
        attachments: [
          {
            filename: "map.pdf",
            content: Buffer.from(attachment.fileKey),
            contentType: "application/pdf",
          },
        ],
      }) as unknown;
      expect(sendMail).toHaveBeenNthCalledWith(1, expected);
      expect(sendMail).toHaveBeenNthCalledWith(2, expected);
    });

    it("fails instead of sending the email without its attachment", async () => {
      const event = await createEvent();
      const attachment = await createAttachment();
      const template = await createTemplate(event.uuid, [attachment.uuid]);
      const participant = await prisma.participant.create({
        data: { email: "b@attachments-int.local", eventUuid: event.uuid },
      });
      files.delete(attachment.fileKey);

      await expect(
        delivery.deliverEmailToParticipants(
          template.id,
          participant.uuid,
          UNKNOWN_UUID,
        ),
      ).rejects.toThrow("NoSuchKey");
      expect(sendMail).not.toHaveBeenCalled();
    });
  });

  describe("reaper", () => {
    it("deletes only expired attachments that no template uses", async () => {
      const event = await createEvent();
      const expired = await createAttachment({ createdAt: hoursAgo(25) });
      const fresh = await createAttachment({ createdAt: hoursAgo(23) });
      // Files of saved templates are kept for as long as the template exists
      const claimed = await createAttachment({
        createdAt: hoursAgo(24 * 365 * 3),
      });
      await createTemplate(event.uuid, [claimed.uuid]);

      await reaper.reapExpiredAttachments();

      expect(await findRow(expired.uuid)).toBeNull();
      expect(files.has(expired.fileKey)).toBe(false);
      for (const { uuid, fileKey } of [fresh, claimed]) {
        expect(await findRow(uuid)).not.toBeNull();
        expect(files.has(fileKey)).toBe(true);
      }
    });
  });
});
