import { AuditLogService } from "src/audit-log/audit-log.service";
import type { AuditActor } from "src/audit-log/audit-log.types";
import { PARTICIPANT_DELETED_EVENT } from "src/common/events/event-names.constants";
import { FormFilledEvent } from "src/common/events/form-filled.event";
import type { ParticipantDeletedEvent } from "src/common/events/participant-deleted.event";
import { EmailDeliveryService } from "src/emails/email-delivery.service";
import { EmailsListeners } from "src/emails/emails.listeners";
import { LogTrigger } from "src/generated/prisma/client";
import { EmailTrigger } from "src/generated/prisma/enums";
import { PrismaService } from "src/prisma/prisma.service";
import { StorageService } from "src/storage/storage.service";

import { NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import type { TestingModule } from "@nestjs/testing";

import { ParticipantsService } from "./participants.service";

const ACTOR: AuditActor = {
  type: LogTrigger.ADMIN,
  uuid: "00000000-0000-4000-8000-0000000000aa",
  name: "Test Admin",
};
const FORM_UUID = "22222222-2222-4222-8222-222222222222";

describe("ParticipantsService companions (integration)", () => {
  let service: ParticipantsService;
  let listeners: EmailsListeners;
  let prisma: PrismaService;

  const createdEventUuids: string[] = [];
  const emit = jest.fn<boolean, [string, unknown]>();
  const sendEmail = jest.fn();

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ParticipantsService,
        EmailsListeners,
        AuditLogService,
        PrismaService,
        { provide: StorageService, useValue: {} },
        {
          provide: ConfigService,
          useValue: { getOrThrow: jest.fn().mockReturnValue("test-bucket") },
        },
        { provide: EventEmitter2, useValue: { emit } },
        {
          provide: EmailDeliveryService,
          useValue: { sendEmailToParticipants: sendEmail },
        },
      ],
    }).compile();

    service = module.get(ParticipantsService);
    listeners = module.get(EmailsListeners);
    prisma = module.get(PrismaService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await prisma.$disconnect();
  });

  /** A participant with a companion, and email templates for filled forms and deletions */
  async function setupGroup() {
    const event = await prisma.event.create({
      data: {
        name: "Companions",
        slug: `participants-companions-${String(Date.now())}-${Math.random().toString(36).slice(2)}`,
        startDate: new Date("2026-06-01"),
        endDate: new Date("2026-06-02"),
      },
    });
    createdEventUuids.push(event.uuid);
    const main = await prisma.participant.create({
      data: { email: "main@example.com", eventUuid: event.uuid },
    });
    const companion = await prisma.participant.create({
      data: {
        email: "companion@example.com",
        eventUuid: event.uuid,
        companionOfUuid: main.uuid,
      },
    });
    const formFilledTemplate = await prisma.emailTemplate.create({
      data: {
        name: "Form filled",
        content: "",
        trigger: EmailTrigger.FORM_FILLED,
        triggerConfig: { formUuid: FORM_UUID },
        eventUuid: event.uuid,
      },
    });
    const deletedTemplate = await prisma.emailTemplate.create({
      data: {
        name: "Deleted",
        content: "",
        trigger: EmailTrigger.PARTICIPANT_DELETED,
        eventUuid: event.uuid,
      },
    });
    return { event, main, companion, formFilledTemplate, deletedTemplate };
  }

  /** Passes the emitted deletion events to the email listener, as the event emitter does */
  async function handleDeletions() {
    for (const [name, event] of emit.mock.calls) {
      if (name === PARTICIPANT_DELETED_EVENT) {
        await listeners.handleParticipantDeletedEvent(
          event as ParticipantDeletedEvent,
        );
      }
    }
  }

  describe("deleting the participant who registered a companion", () => {
    it.each<{
      name: string;
      remove: (eventUuid: string, uuid: string) => Promise<unknown>;
    }>([
      {
        name: "one by one",
        remove: async (eventUuid, uuid) =>
          service.remove(eventUuid, uuid, ACTOR),
      },
      {
        name: "in bulk",
        remove: async (eventUuid, uuid) =>
          service.removeMany(eventUuid, [uuid], ACTOR),
      },
    ])(
      "turns the companion into a regular participant who gets emails ($name)",
      async ({ remove }) => {
        const { event, main, companion, formFilledTemplate, deletedTemplate } =
          await setupGroup();
        const fillForm = async () =>
          listeners.handleFormFilledEvent(
            new FormFilledEvent(FORM_UUID, companion.uuid, event.uuid),
          );

        await fillForm();
        expect(sendEmail).not.toHaveBeenCalled();

        await remove(event.uuid, main.uuid);
        await handleDeletions();

        const remaining = await prisma.participant.findMany({
          where: { eventUuid: event.uuid },
        });
        expect(remaining).toEqual([
          expect.objectContaining({
            uuid: companion.uuid,
            companionOfUuid: null,
          }),
        ]);
        expect(sendEmail).toHaveBeenCalledTimes(1);
        expect(sendEmail).toHaveBeenCalledWith(
          deletedTemplate.uuid,
          [main.uuid],
          expect.objectContaining({ email: main.email }),
        );

        sendEmail.mockClear();
        await fillForm();
        expect(sendEmail).toHaveBeenCalledTimes(1);
        expect(sendEmail).toHaveBeenCalledWith(formFilledTemplate.uuid, [
          companion.uuid,
        ]);
      },
    );

    it("emails only the participant when the whole group is deleted", async () => {
      const { event, main, companion, deletedTemplate } = await setupGroup();

      await service.removeMany(event.uuid, [main.uuid, companion.uuid], ACTOR);
      await handleDeletions();

      expect(
        await prisma.participant.count({ where: { eventUuid: event.uuid } }),
      ).toBe(0);
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(sendEmail).toHaveBeenCalledWith(
        deletedTemplate.uuid,
        [main.uuid],
        expect.anything(),
      );
    });
  });

  describe("findOnePublic", () => {
    it("generates a separate random editToken per participant and omits both tokens from the public response", async () => {
      const { event, main, companion } = await setupGroup();

      expect(main.editToken).toHaveLength(64);
      expect(companion.editToken).toHaveLength(64);
      expect(main.editToken).not.toBe(main.ticketToken);
      expect(companion.editToken).not.toBe(companion.ticketToken);
      expect(main.editToken).not.toBe(companion.editToken);

      const result = await service.findOnePublic(
        event.slug,
        main.editToken,
        [],
      );

      expect(result).toMatchObject({
        uuid: main.uuid,
        companions: [{ uuid: companion.uuid, email: companion.email }],
      });
      const response = JSON.stringify(result);
      expect(response).not.toContain("ticketToken");
      expect(response).not.toContain("editToken");
      expect(response).not.toContain(main.ticketToken);
      expect(response).not.toContain(companion.ticketToken);
      expect(response).not.toContain(main.editToken);
      expect(response).not.toContain(companion.editToken);
    });

    it("rejects participant uuid, ticketToken, and wrong event slug", async () => {
      const { event, main } = await setupGroup();

      await expect(
        service.findOnePublic(event.slug, main.uuid, []),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.findOnePublic(event.slug, main.ticketToken, []),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.findOnePublic("wrong-slug", main.editToken, []),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
