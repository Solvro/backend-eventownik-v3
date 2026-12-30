import { AuditAction } from "src/audit-log/audit-log.constants";
import { AuditLogService } from "src/audit-log/audit-log.service";
import { BlocksService } from "src/blocks/blocks.service";
import { LogTrigger } from "src/generated/prisma/client";
import type { Attribute, Event, Form } from "src/generated/prisma/client";
import { AttributeType, EventLinkType } from "src/generated/prisma/enums";
import { ParticipantListingDto } from "src/participants/dto/participant-listing.dto";
import { ParticipantsService } from "src/participants/participants.service";
import { PrismaService } from "src/prisma/prisma.service";
import { StorageService } from "src/storage/storage.service";

import { BadRequestException, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";

import type { FormSubmitionDto } from "./dto/form-submition.dto";
import { FormsService } from "./forms.service";

describe("Forms -> Participants Integration", () => {
  let formsService: FormsService;
  let participantsService: ParticipantsService;
  let prisma: PrismaService;
  let mockStorageService: {
    upload: jest.Mock;
    delete: jest.Mock;
    getSignedUrl: jest.Mock;
    extractKey: jest.Mock;
  };

  const createdEventUuids: string[] = [];
  const registrationConsent = { gdprConsent: true, termsAccepted: true };
  const requestMetadata = { ip: "203.0.113.5", userAgent: "int-test-agent" };

  beforeAll(async () => {
    mockStorageService = {
      upload: jest.fn(),
      delete: jest.fn(),
      getSignedUrl: jest.fn(
        // eslint-disable-next-line @typescript-eslint/require-await
        async (bucket: string, key: string) =>
          `https://cdn.example.com/${bucket}/${key}?signed=1`,
      ),
      extractKey: jest.fn((_bucket: string, value: string) => value),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FormsService,
        ParticipantsService,
        AuditLogService,
        BlocksService,
        PrismaService,
        {
          provide: StorageService,
          useValue: mockStorageService,
        },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: jest.fn().mockReturnValue("test-bucket"),
          },
        },
        {
          provide: EventEmitter2,
          useValue: { emit: jest.fn() },
        },
      ],
    }).compile();

    formsService = module.get<FormsService>(FormsService);
    participantsService = module.get<ParticipantsService>(ParticipantsService);
    prisma = module.get<PrismaService>(PrismaService);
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

  async function createEvent(): Promise<Event> {
    const event = await prisma.event.create({
      data: {
        name: "Test Event",
        slug: `forms-participants-int-${String(Date.now())}-${Math.random().toString(36).slice(2)}`,
        startDate: new Date("2025-06-01"),
        endDate: new Date("2025-06-02"),
      },
    });
    createdEventUuids.push(event.uuid);
    return event;
  }

  async function createRegistrationForm(
    options: { dataRecipients?: string; hasPolicyLink?: boolean } = {},
  ) {
    const event = await createEvent();
    const form = await createForm(event.uuid);
    await prisma.event.update({
      where: { uuid: event.uuid },
      data: {
        registerFormUuid: form.uuid,
        dataRecipients: options.dataRecipients,
        ...(options.hasPolicyLink === true && {
          links: {
            create: {
              type: EventLinkType.policy,
              url: "https://example.com/terms",
            },
          },
        }),
      },
    });
    return { event, form };
  }

  async function setupUpdateScenario() {
    const event = await createEvent();
    const nickAttribute = await createAttribute(event.uuid, {
      type: AttributeType.text,
      name: "Nick",
    });
    const updateForm = await createForm(event.uuid, {
      name: "Profile update form",
    });
    await createFormDefinition(updateForm.uuid, nickAttribute.uuid, false);

    const participant = await prisma.participant.create({
      data: {
        email: `participant-${String(Date.now())}-${Math.random().toString(36).slice(2)}@example.com`,
        eventUuid: event.uuid,
        attributes: {
          create: [{ attributeUuid: nickAttribute.uuid, value: "before" }],
        },
      },
    });

    return { event, nickAttribute, updateForm, participant };
  }

  async function createAttribute(
    eventUuid: string,
    overrides: Partial<{
      type: AttributeType;
      name: string;
      order: number;
      config: object;
    }> = {},
  ): Promise<Attribute> {
    return prisma.attribute.create({
      data: {
        eventUuid,
        type: AttributeType.text,
        name: "Test Attribute",
        order: 1,
        config: {},
        ...overrides,
      },
    });
  }

  async function createForm(
    eventUuid: string,
    overrides: Partial<{ name: string; isOpen: boolean }> = {},
  ): Promise<Form> {
    return prisma.form.create({
      data: {
        name: "Test Form",
        eventUuid,
        isOpen: true,
        ...overrides,
      },
    });
  }

  async function createFormDefinition(
    formUuid: string,
    attributeUuid: string,
    isRequired: boolean,
  ) {
    return prisma.formDefinition.create({
      data: { formUuid, attributeUuid, isRequired, order: 1 },
    });
  }

  describe("empty optional attributes on submission", () => {
    it("registers a participant successfully when an optional select field is left empty", async () => {
      const event = await createEvent();
      const selectAttribute = await createAttribute(event.uuid, {
        type: AttributeType.select,
        name: "Shirt size",
        config: { options: ["S", "M", "L"] },
      });
      const form = await createForm(event.uuid);
      await prisma.event.update({
        where: { uuid: event.uuid },
        data: { registerFormUuid: form.uuid },
      });
      await createFormDefinition(form.uuid, selectAttribute.uuid, false);

      const submissionData = {
        email: `participant-${String(Date.now())}@example.com`,
        ...registrationConsent,
        attributes: [[{ attributeUuid: selectAttribute.uuid, value: "" }]],
      } as unknown as FormSubmitionDto;

      const participant = await formsService.formSubmit(
        event.slug,
        form.uuid,
        submissionData,
        requestMetadata,
      );

      expect(participant).toBeDefined();

      const storedAttribute = await prisma.participantAttribute.findUnique({
        where: {
          participantUuid_attributeUuid: {
            participantUuid: participant.uuid,
            attributeUuid: selectAttribute.uuid,
          },
        },
      });
      expect(storedAttribute?.value).toBeNull();
    });

    it("registers a participant successfully when an optional date field is left empty", async () => {
      const event = await createEvent();
      const dateAttribute = await createAttribute(event.uuid, {
        type: AttributeType.date,
        name: "Birthday",
      });
      const form = await createForm(event.uuid);
      await prisma.event.update({
        where: { uuid: event.uuid },
        data: { registerFormUuid: form.uuid },
      });
      await createFormDefinition(form.uuid, dateAttribute.uuid, false);

      const submissionData = {
        email: `participant-${String(Date.now())}@example.com`,
        ...registrationConsent,
        attributes: [[{ attributeUuid: dateAttribute.uuid, value: "" }]],
      } as unknown as FormSubmitionDto;

      const participant = await formsService.formSubmit(
        event.slug,
        form.uuid,
        submissionData,
        requestMetadata,
      );

      expect(participant).toBeDefined();
    });
  });

  describe("registration consent", () => {
    it("stores the consent evidence together with the participant", async () => {
      const { event, form } = await createRegistrationForm({
        dataRecipients: "Shared with Example Sp. z o.o.",
        hasPolicyLink: true,
      });
      const before = new Date();

      const participant = await formsService.formSubmit(
        event.slug,
        form.uuid,
        {
          email: `consent-${String(Date.now())}@example.com`,
          ...registrationConsent,
          attributes: [],
        } as unknown as FormSubmitionDto,
        requestMetadata,
      );

      const consent = await prisma.participantConsent.findUnique({
        where: { participantUuid: participant.uuid },
      });
      expect(consent).toMatchObject({
        ip: requestMetadata.ip,
        userAgent: requestMetadata.userAgent,
        dataRecipientsSnapshot: "Shared with Example Sp. z o.o.",
      });
      expect(consent?.gdprConsentedAt.getTime()).toBeGreaterThanOrEqual(
        before.getTime(),
      );
      expect(consent?.termsAcceptedAt).toEqual(consent?.gdprConsentedAt);
    });

    it("keeps the original dataRecipients text after the admin edits it", async () => {
      const { event, form } = await createRegistrationForm({
        dataRecipients: "Old recipients",
      });

      const participant = await formsService.formSubmit(
        event.slug,
        form.uuid,
        {
          email: `snapshot-${String(Date.now())}@example.com`,
          ...registrationConsent,
          attributes: [],
        } as unknown as FormSubmitionDto,
        requestMetadata,
      );
      await prisma.event.update({
        where: { uuid: event.uuid },
        data: { dataRecipients: "New recipients" },
      });

      const consent = await prisma.participantConsent.findUnique({
        where: { participantUuid: participant.uuid },
      });
      expect(consent?.dataRecipientsSnapshot).toBe("Old recipients");
    });

    it("creates neither participant nor consent when consent is missing", async () => {
      const { event, form } = await createRegistrationForm();
      const email = `no-consent-${String(Date.now())}@example.com`;

      await expect(
        formsService.formSubmit(
          event.slug,
          form.uuid,
          { email, attributes: [] } as unknown as FormSubmitionDto,
          requestMetadata,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(
        await prisma.participant.count({ where: { eventUuid: event.uuid } }),
      ).toBe(0);
    });

    it("rejects the registration without terms when the event has a policy link", async () => {
      const { event, form } = await createRegistrationForm({
        hasPolicyLink: true,
      });

      await expect(
        formsService.formSubmit(
          event.slug,
          form.uuid,
          {
            email: `no-terms-${String(Date.now())}@example.com`,
            gdprConsent: true,
            attributes: [],
          } as unknown as FormSubmitionDto,
          requestMetadata,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(
        await prisma.participant.count({ where: { eventUuid: event.uuid } }),
      ).toBe(0);
    });

    it("registers without terms and stores no terms acceptance when the event has no policy link", async () => {
      const { event, form } = await createRegistrationForm();

      const participant = await formsService.formSubmit(
        event.slug,
        form.uuid,
        {
          email: `without-terms-${String(Date.now())}@example.com`,
          gdprConsent: true,
          attributes: [],
        } as unknown as FormSubmitionDto,
        requestMetadata,
      );

      const consent = await prisma.participantConsent.findUnique({
        where: { participantUuid: participant.uuid },
      });
      expect(consent?.gdprConsentedAt).toBeInstanceOf(Date);
      expect(consent?.termsAcceptedAt).toBeNull();
    });

    it("removes the consent row when the participant is deleted", async () => {
      const { event, form } = await createRegistrationForm();
      const participant = await formsService.formSubmit(
        event.slug,
        form.uuid,
        {
          email: `erasure-${String(Date.now())}@example.com`,
          ...registrationConsent,
          attributes: [],
        } as unknown as FormSubmitionDto,
        requestMetadata,
      );

      await prisma.participant.delete({ where: { uuid: participant.uuid } });

      expect(
        await prisma.participantConsent.count({
          where: { participantUuid: participant.uuid },
        }),
      ).toBe(0);
    });

    it("reports consent in the participants list", async () => {
      const { event, form } = await createRegistrationForm();
      await formsService.formSubmit(
        event.slug,
        form.uuid,
        {
          email: `listed-${String(Date.now())}@example.com`,
          ...registrationConsent,
          attributes: [],
        } as unknown as FormSubmitionDto,
        requestMetadata,
      );
      await prisma.participant.create({
        data: {
          email: `imported-${String(Date.now())}@example.com`,
          eventUuid: event.uuid,
        },
      });

      const list = await participantsService.findAll(
        event.uuid,
        new ParticipantListingDto(),
      );

      const byPrefix = (prefix: string) =>
        list.data.find((p) => p.email.startsWith(prefix));
      expect(byPrefix("listed-")).toMatchObject({ gdprConsent: true });
      expect(byPrefix("listed-")?.gdprConsentAt).toBeInstanceOf(Date);
      expect(byPrefix("imported-")).toMatchObject({
        gdprConsent: false,
        gdprConsentAt: null,
      });
    });
  });

  describe("file replacement rollback safety", () => {
    it("does not delete the old file when a later required-field check rejects the submission", async () => {
      const event = await createEvent();
      const fileAttribute = await createAttribute(event.uuid, {
        type: AttributeType.file,
        name: "Resume",
      });
      const requiredTextAttribute = await createAttribute(event.uuid, {
        type: AttributeType.text,
        name: "Full name",
        order: 2,
      });
      const updateForm = await createForm(event.uuid, {
        name: "Profile update form",
      });
      await createFormDefinition(updateForm.uuid, fileAttribute.uuid, false);
      await createFormDefinition(
        updateForm.uuid,
        requiredTextAttribute.uuid,
        true,
      );

      const participant = await prisma.participant.create({
        data: {
          email: `participant-${String(Date.now())}@example.com`,
          eventUuid: event.uuid,
          attributes: {
            create: [
              { attributeUuid: fileAttribute.uuid, value: "old-file-key" },
              {
                attributeUuid: requiredTextAttribute.uuid,
                value: "Existing Name",
              },
            ],
          },
        },
      });

      const uploadedFile = await prisma.uploadedFile.create({
        data: {
          fileKey: "new-file-key",
          originalName: "resume.pdf",
          mimeType: "application/pdf",
          size: 1024,
          formUuid: updateForm.uuid,
          sourceIp: "127.0.0.1",
        },
      });

      const submissionData = {
        editToken: participant.editToken,
        attributes: [
          [
            { attributeUuid: fileAttribute.uuid, value: uploadedFile.uuid },
            { attributeUuid: requiredTextAttribute.uuid, value: "" },
          ],
        ],
      } as unknown as FormSubmitionDto;

      await expect(
        formsService.formSubmit(event.slug, updateForm.uuid, submissionData),
      ).rejects.toThrow(BadRequestException);

      expect(mockStorageService.delete).not.toHaveBeenCalled();

      const storedFileAttribute = await prisma.participantAttribute.findUnique({
        where: {
          participantUuid_attributeUuid: {
            participantUuid: participant.uuid,
            attributeUuid: fileAttribute.uuid,
          },
        },
      });
      expect(storedFileAttribute?.value).toBe("old-file-key");
    });
  });

  describe("drawing attribute behaves like file, but images only", () => {
    it("accepts an image upload for a drawing attribute", async () => {
      const event = await createEvent();
      const drawingAttribute = await createAttribute(event.uuid, {
        type: AttributeType.drawing,
        name: "Signature",
      });
      const form = await createForm(event.uuid);
      await prisma.event.update({
        where: { uuid: event.uuid },
        data: { registerFormUuid: form.uuid },
      });
      await createFormDefinition(form.uuid, drawingAttribute.uuid, false);

      const uploadedFile = await prisma.uploadedFile.create({
        data: {
          fileKey: "signature-key.png",
          originalName: "signature.png",
          mimeType: "image/png",
          size: 512,
          formUuid: form.uuid,
          sourceIp: "127.0.0.1",
        },
      });

      const submissionData = {
        email: `participant-${String(Date.now())}@example.com`,
        ...registrationConsent,
        attributes: [
          [{ attributeUuid: drawingAttribute.uuid, value: uploadedFile.uuid }],
        ],
      } as unknown as FormSubmitionDto;

      const participant = await formsService.formSubmit(
        event.slug,
        form.uuid,
        submissionData,
        requestMetadata,
      );

      const storedAttribute = await prisma.participantAttribute.findUnique({
        where: {
          participantUuid_attributeUuid: {
            participantUuid: participant.uuid,
            attributeUuid: drawingAttribute.uuid,
          },
        },
      });
      expect(storedAttribute?.value).toBe("signature-key.png");
    });

    it("rejects a non-image upload for a drawing attribute", async () => {
      const event = await createEvent();
      const drawingAttribute = await createAttribute(event.uuid, {
        type: AttributeType.drawing,
        name: "Signature",
      });
      const form = await createForm(event.uuid);
      await prisma.event.update({
        where: { uuid: event.uuid },
        data: { registerFormUuid: form.uuid },
      });
      await createFormDefinition(form.uuid, drawingAttribute.uuid, false);

      const uploadedFile = await prisma.uploadedFile.create({
        data: {
          fileKey: "not-an-image-key.pdf",
          originalName: "document.pdf",
          mimeType: "application/pdf",
          size: 512,
          formUuid: form.uuid,
          sourceIp: "127.0.0.1",
        },
      });

      const submissionData = {
        email: `participant-${String(Date.now())}@example.com`,
        ...registrationConsent,
        attributes: [
          [{ attributeUuid: drawingAttribute.uuid, value: uploadedFile.uuid }],
        ],
      } as unknown as FormSubmitionDto;

      await expect(
        formsService.formSubmit(
          event.slug,
          form.uuid,
          submissionData,
          requestMetadata,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("required field omitted on update falls back to the existing value", () => {
    it("does not fail when a required file attribute is omitted because it's unchanged", async () => {
      const event = await createEvent();
      const fileAttribute = await createAttribute(event.uuid, {
        type: AttributeType.file,
        name: "Resume",
      });
      const updateForm = await createForm(event.uuid, {
        name: "Profile update form",
      });
      await createFormDefinition(updateForm.uuid, fileAttribute.uuid, true);

      const participant = await prisma.participant.create({
        data: {
          email: `participant-${String(Date.now())}@example.com`,
          eventUuid: event.uuid,
          attributes: {
            create: [
              { attributeUuid: fileAttribute.uuid, value: "existing-key.png" },
            ],
          },
        },
      });

      const submissionData = {
        editToken: participant.editToken,
        attributes: [],
      } as unknown as FormSubmitionDto;

      const result = await formsService.formSubmit(
        event.slug,
        updateForm.uuid,
        submissionData,
      );

      expect(result).toBeDefined();

      const storedAttribute = await prisma.participantAttribute.findUnique({
        where: {
          participantUuid_attributeUuid: {
            participantUuid: participant.uuid,
            attributeUuid: fileAttribute.uuid,
          },
        },
      });
      expect(storedAttribute?.value).toBe("existing-key.png");
      expect(mockStorageService.delete).not.toHaveBeenCalled();
    });
  });

  describe("participant edit token and email immutability", () => {
    it("updates attributes by editToken and records participant audit log without leaking the token", async () => {
      const { event, nickAttribute, updateForm, participant } =
        await setupUpdateScenario();

      const updated = await formsService.formSubmit(
        event.slug,
        updateForm.uuid,
        {
          editToken: participant.editToken,
          attributes: [[{ attributeUuid: nickAttribute.uuid, value: "after" }]],
        } as unknown as FormSubmitionDto,
      );

      expect(updated.uuid).toBe(participant.uuid);
      const storedAttribute = await prisma.participantAttribute.findUnique({
        where: {
          participantUuid_attributeUuid: {
            participantUuid: participant.uuid,
            attributeUuid: nickAttribute.uuid,
          },
        },
      });
      expect(storedAttribute?.value).toBe("after");

      const auditEntries = await prisma.auditLog.findMany({
        where: { eventUuid: event.uuid },
      });
      expect(auditEntries).toHaveLength(1);
      expect(auditEntries[0]).toMatchObject({
        action: AuditAction.ParticipantUpdated,
        actorType: LogTrigger.PARTICIPANT,
        actorUuid: participant.uuid,
        actorName: participant.email,
        entityUuid: participant.uuid,
        entityLabel: participant.email,
      });
      expect(auditEntries[0].changes).toMatchObject([
        { kind: "value", field: "Nick", from: "before", to: "after" },
      ]);
      expect(JSON.stringify(auditEntries[0])).not.toContain(
        participant.editToken,
      );
    });

    it("rejects non-registration form submission when editToken is missing", async () => {
      const { event, nickAttribute, updateForm } = await setupUpdateScenario();

      await expect(
        formsService.formSubmit(event.slug, updateForm.uuid, {
          attributes: [[{ attributeUuid: nickAttribute.uuid, value: "after" }]],
        } as unknown as FormSubmitionDto),
      ).rejects.toThrow(BadRequestException);

      expect(
        await prisma.auditLog.count({ where: { eventUuid: event.uuid } }),
      ).toBe(0);
    });

    it("rejects participant uuid, ticketToken, and an editToken from another event", async () => {
      const { event, nickAttribute, updateForm, participant } =
        await setupUpdateScenario();
      const otherEvent = await createEvent();
      const outsider = await prisma.participant.create({
        data: {
          email: `outsider-${String(Date.now())}@example.com`,
          eventUuid: otherEvent.uuid,
        },
      });

      for (const invalidToken of [
        participant.uuid,
        participant.ticketToken,
        outsider.editToken,
      ]) {
        await expect(
          formsService.formSubmit(event.slug, updateForm.uuid, {
            editToken: invalidToken,
            attributes: [
              [{ attributeUuid: nickAttribute.uuid, value: "hacked" }],
            ],
          } as unknown as FormSubmitionDto),
        ).rejects.toThrow(NotFoundException);
      }

      const storedAttribute = await prisma.participantAttribute.findUnique({
        where: {
          participantUuid_attributeUuid: {
            participantUuid: participant.uuid,
            attributeUuid: nickAttribute.uuid,
          },
        },
      });
      expect(storedAttribute?.value).toBe("before");
      expect(
        await prisma.auditLog.count({ where: { eventUuid: event.uuid } }),
      ).toBe(0);
    });

    it("ignores email changes submitted through a public form and does not log an email change", async () => {
      const { event, nickAttribute, updateForm, participant } =
        await setupUpdateScenario();

      await formsService.formSubmit(event.slug, updateForm.uuid, {
        editToken: participant.editToken,
        email: "attacker@example.com",
        attributes: [[{ attributeUuid: nickAttribute.uuid, value: "updated" }]],
      } as unknown as FormSubmitionDto);

      const stored = await prisma.participant.findUniqueOrThrow({
        where: { uuid: participant.uuid },
      });
      expect(stored.email).toBe(participant.email);

      const auditEntries = await prisma.auditLog.findMany({
        where: { eventUuid: event.uuid },
      });
      expect(auditEntries).toHaveLength(1);
      expect(auditEntries[0].changes).toEqual([
        expect.objectContaining({
          field: "Nick",
          from: "before",
          to: "updated",
        }),
      ]);
      expect(JSON.stringify(auditEntries[0])).not.toContain(
        "attacker@example.com",
      );
    });

    it("writes no audit log when only a new email is submitted on a public form", async () => {
      const { event, updateForm, participant } = await setupUpdateScenario();

      await formsService.formSubmit(event.slug, updateForm.uuid, {
        editToken: participant.editToken,
        email: "attacker@example.com",
        attributes: [],
      } as unknown as FormSubmitionDto);

      const stored = await prisma.participant.findUniqueOrThrow({
        where: { uuid: participant.uuid },
      });
      expect(stored.email).toBe(participant.email);
      expect(
        await prisma.auditLog.count({ where: { eventUuid: event.uuid } }),
      ).toBe(0);
    });
  });
});
