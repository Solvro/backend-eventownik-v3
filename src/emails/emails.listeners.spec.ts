import { FormFilledEvent } from "src/common/events/form-filled.event";
import { ParticipantRegisteredEvent } from "src/common/events/participant-registered.event";
import { EmailTrigger } from "src/generated/prisma/enums";
import { PrismaService } from "src/prisma/prisma.service";

import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";

import { EmailDeliveryService } from "./email-delivery.service";
import { EmailsListeners } from "./emails.listeners";

describe("EmailsListeners", () => {
  let listeners: EmailsListeners;
  let findManyMock: jest.Mock;
  let sendEmailMock: jest.Mock;
  let findParticipantMock: jest.Mock;

  beforeEach(async () => {
    findManyMock = jest.fn();
    sendEmailMock = jest.fn();
    findParticipantMock = jest
      .fn()
      .mockResolvedValue({ companionOfUuid: null });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailsListeners,
        {
          provide: EmailDeliveryService,
          useValue: {
            sendEmailToParticipants: sendEmailMock,
          },
        },
        {
          provide: PrismaService,
          useValue: {
            emailTemplate: {
              findMany: findManyMock,
            },
            participant: {
              findUnique: findParticipantMock,
            },
          },
        },
      ],
    }).compile();

    listeners = module.get<EmailsListeners>(EmailsListeners);
  });

  it("should be defined", () => {
    expect(listeners).toBeDefined();
  });

  describe("handleParticipantRegisteredEvent", () => {
    it("should send email to the registered participant if template exists", async () => {
      const event = new ParticipantRegisteredEvent(
        "participant-uuid",
        "event-uuid",
      );
      const templateUuid = "template-uuid";

      findManyMock.mockResolvedValue([
        { uuid: templateUuid, trigger: EmailTrigger.PARTICIPANT_REGISTERED },
      ]);

      await listeners.handleParticipantRegisteredEvent(event);

      expect(findManyMock).toHaveBeenCalledWith({
        where: {
          eventUuid: event.eventUuid,
          trigger: EmailTrigger.PARTICIPANT_REGISTERED,
        },
      });
      expect(sendEmailMock).toHaveBeenCalledWith(templateUuid, [
        event.participantUuid,
      ]);
    });
  });

  describe("handleFormFilledEvent", () => {
    it("should send email to the participant if config matches formUuid", async () => {
      const event = new FormFilledEvent(
        "form-uuid",
        "participant-uuid",
        "event-uuid",
      );
      const templateUuid = "template-uuid";

      findManyMock.mockResolvedValue([
        {
          uuid: templateUuid,
          trigger: EmailTrigger.FORM_FILLED,
          triggerConfig: { formUuid: "form-uuid" },
        },
      ]);

      await listeners.handleFormFilledEvent(event);

      expect(sendEmailMock).toHaveBeenCalledWith(templateUuid, [
        event.participantUuid,
      ]);
    });

    it("should not send email if config formUuid does not match", async () => {
      const event = new FormFilledEvent(
        "form-uuid-1",
        "participant-uuid",
        "event-uuid",
      );
      const templateUuid = "template-uuid";

      findManyMock.mockResolvedValue([
        {
          uuid: templateUuid,
          trigger: EmailTrigger.FORM_FILLED,
          triggerConfig: { formUuid: "form-uuid-2" },
        },
      ]);

      await listeners.handleFormFilledEvent(event);

      expect(sendEmailMock).not.toHaveBeenCalled();
    });
  });

  describe("companions", () => {
    const companionUuid = "6f1c1d1e-2b3a-4c5d-8e9f-0a1b2c3d4e5f";

    it("does not send automatic emails to a companion", async () => {
      findParticipantMock.mockResolvedValue({
        companionOfUuid: "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
      });
      findManyMock.mockResolvedValue([{ uuid: "template-uuid" }]);

      await listeners.handleParticipantRegisteredEvent(
        new ParticipantRegisteredEvent(companionUuid, "event-uuid"),
      );
      await listeners.handleFormFilledEvent(
        new FormFilledEvent("form-uuid", companionUuid, "event-uuid"),
      );

      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("sends automatic emails to a participant who registered on their own", async () => {
      findManyMock.mockResolvedValue([{ uuid: "template-uuid" }]);

      await listeners.handleParticipantRegisteredEvent(
        new ParticipantRegisteredEvent(companionUuid, "event-uuid"),
      );

      expect(sendEmailMock).toHaveBeenCalledWith("template-uuid", [
        companionUuid,
      ]);
    });
  });
});
