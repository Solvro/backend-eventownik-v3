import { AuditAction } from "src/audit-log/audit-log.constants";
import { AuditLogService } from "src/audit-log/audit-log.service";
import { BlocksService } from "src/blocks/blocks.service";
import {
  FORM_FILLED_EVENT,
  PARTICIPANT_REGISTERED_EVENT,
} from "src/common/events/event-names.constants";
import { AttributeType } from "src/generated/prisma/client";
import type {
  Attribute,
  Block,
  Event,
  Form,
} from "src/generated/prisma/client";
import { ParticipantsService } from "src/participants/participants.service";
import { PrismaService } from "src/prisma/prisma.service";
import { StorageService } from "src/storage/storage.service";

import { BadRequestException, ConflictException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";

import type { FormSubmitionDto } from "./dto/form-submition.dto";
import { FormsService } from "./forms.service";

const REQUEST = { ip: "127.0.0.1", userAgent: "jest" };

describe("FormsService companions (integration)", () => {
  let service: FormsService;
  let prisma: PrismaService;
  const emit = jest.fn<boolean, [string, unknown]>();

  const createdEventUuids: string[] = [];

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FormsService,
        ParticipantsService,
        AuditLogService,
        BlocksService,
        PrismaService,
        { provide: StorageService, useValue: {} },
        {
          provide: ConfigService,
          useValue: { getOrThrow: jest.fn().mockReturnValue("test-bucket") },
        },
        { provide: EventEmitter2, useValue: { emit } },
      ],
    }).compile();

    service = module.get<FormsService>(FormsService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  beforeEach(() => {
    emit.mockClear();
  });

  afterAll(async () => {
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await prisma.$disconnect();
  });

  interface Setup {
    event: Event;
    form: Form;
    nameAttribute: Attribute;
    tableAttribute: Attribute;
    table: Block;
  }

  async function setup(
    options: {
      allowCompanions?: boolean;
      maxCompanions?: number;
      participantsLimit?: number | null;
      tableCapacity?: number | null;
    } = {},
  ): Promise<Setup> {
    const event = await prisma.event.create({
      data: {
        name: "Companions Event",
        slug: `forms-companions-int-${String(Date.now())}-${Math.random().toString(36).slice(2)}`,
        startDate: new Date("2025-06-01"),
        endDate: new Date("2025-06-02"),
        participantsLimit: options.participantsLimit ?? null,
      },
    });
    createdEventUuids.push(event.uuid);

    const nameAttribute = await prisma.attribute.create({
      data: {
        eventUuid: event.uuid,
        name: "Name",
        type: AttributeType.text,
        order: 1,
      },
    });
    const tableAttribute = await prisma.attribute.create({
      data: {
        eventUuid: event.uuid,
        name: "Table",
        type: AttributeType.block,
        order: 2,
      },
    });
    const root = await prisma.block.create({
      data: {
        name: "Tables",
        attributeUuid: tableAttribute.uuid,
        isRootBlock: true,
      },
    });
    const table = await prisma.block.create({
      data: {
        name: "Table 1",
        attributeUuid: tableAttribute.uuid,
        parentUuid: root.uuid,
        capacity: options.tableCapacity ?? null,
      },
    });

    const form = await prisma.form.create({
      data: {
        name: "Registration",
        eventUuid: event.uuid,
        isOpen: true,
        allowCompanions: options.allowCompanions ?? true,
        maxCompanions: options.maxCompanions ?? 2,
        formDefinitions: {
          create: [
            { attributeUuid: nameAttribute.uuid, isRequired: true, order: 1 },
            { attributeUuid: tableAttribute.uuid, isRequired: false, order: 2 },
          ],
        },
      },
    });
    await prisma.event.update({
      where: { uuid: event.uuid },
      data: { registerFormUuid: form.uuid },
    });

    return { event, form, nameAttribute, tableAttribute, table };
  }

  function person(
    data: Setup,
    email: string,
    name: string,
    withTable = false,
  ): { email: string; attributes: FormSubmitionDto["attributes"] } {
    return {
      email,
      attributes: [
        { attributeUuid: data.nameAttribute.uuid, value: name },
        ...(withTable
          ? [
              {
                attributeUuid: data.tableAttribute.uuid,
                value: [data.table.uuid],
              },
            ]
          : []),
      ],
    };
  }

  function submission(
    main: ReturnType<typeof person>,
    companions: ReturnType<typeof person>[],
  ): FormSubmitionDto {
    return {
      ...main,
      companions,
      gdprConsent: true,
      "cf-turnstile-response": "token",
    };
  }

  async function participantsOf(eventUuid: string) {
    return prisma.participant.findMany({
      where: { eventUuid },
      include: { attributes: true, consent: true },
      orderBy: { createdAt: "asc" },
    });
  }

  it("registers the participant and companions as linked participants", async () => {
    const data = await setup();

    const result = await service.formSubmit(
      data.event.slug,
      data.form.uuid,
      submission(person(data, "main@example.com", "Main"), [
        person(data, "first@example.com", "First"),
        person(data, "second@example.com", "Second"),
      ]),
      REQUEST,
    );

    const participants = await participantsOf(data.event.uuid);
    expect(participants).toHaveLength(3);
    const main = participants.find((p) => p.email === "main@example.com");
    expect(main?.companionOfUuid).toBeNull();
    const companions = participants.filter((p) => p.email !== main?.email);
    for (const companion of companions) {
      expect(companion.companionOfUuid).toBe(main?.uuid);
      expect(companion.consent).not.toBeNull();
      expect(companion.attributes).toHaveLength(1);
    }
    expect(result.uuid).toBe(main?.uuid);
    expect(result.companions?.map((c) => c.email).toSorted()).toEqual([
      "first@example.com",
      "second@example.com",
    ]);
  });

  it("notifies only the registering participant", async () => {
    const data = await setup();

    const result = await service.formSubmit(
      data.event.slug,
      data.form.uuid,
      submission(person(data, "main@example.com", "Main"), [
        person(data, "first@example.com", "First"),
      ]),
      REQUEST,
    );

    const registeredEvents = emit.mock.calls.filter(
      ([name]) => name === PARTICIPANT_REGISTERED_EVENT,
    );
    expect(registeredEvents).toHaveLength(1);
    expect(registeredEvents[0][1]).toMatchObject({
      participantUuid: result.uuid,
    });
    const filledEvents = emit.mock.calls.filter(
      ([name]) => name === FORM_FILLED_EVENT,
    );
    expect(filledEvents).toHaveLength(1);
  });

  it("records the companion link in the audit log", async () => {
    const data = await setup();

    const result = await service.formSubmit(
      data.event.slug,
      data.form.uuid,
      submission(person(data, "main@example.com", "Main"), [
        person(data, "first@example.com", "First"),
      ]),
      REQUEST,
    );

    const companionUuid = result.companions?.[0].uuid;
    const log = await prisma.auditLog.findFirst({
      where: { eventUuid: data.event.uuid, entityUuid: companionUuid },
    });
    expect(log?.action).toBe(AuditAction.ParticipantRegistered);
    expect(log?.actorUuid).toBe(result.uuid);
    expect(log?.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "companionOf",
          to: "main@example.com",
        }),
      ]),
    );
  });

  it("rejects companions when the form does not allow them", async () => {
    const data = await setup({ allowCompanions: false });

    await expect(
      service.formSubmit(
        data.event.slug,
        data.form.uuid,
        submission(person(data, "main@example.com", "Main"), [
          person(data, "first@example.com", "First"),
        ]),
        REQUEST,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(await participantsOf(data.event.uuid)).toHaveLength(0);
  });

  it("rejects more companions than the form allows", async () => {
    const data = await setup({ maxCompanions: 1 });

    await expect(
      service.formSubmit(
        data.event.slug,
        data.form.uuid,
        submission(person(data, "main@example.com", "Main"), [
          person(data, "first@example.com", "First"),
          person(data, "second@example.com", "Second"),
        ]),
        REQUEST,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("counts every companion against the participants limit", async () => {
    const data = await setup({ participantsLimit: 2 });

    await expect(
      service.formSubmit(
        data.event.slug,
        data.form.uuid,
        submission(person(data, "main@example.com", "Main"), [
          person(data, "first@example.com", "First"),
          person(data, "second@example.com", "Second"),
        ]),
        REQUEST,
      ),
    ).rejects.toThrow(/Not enough places left: 2 available, 3 requested/);
    expect(await participantsOf(data.event.uuid)).toHaveLength(0);

    await service.formSubmit(
      data.event.slug,
      data.form.uuid,
      submission(person(data, "main@example.com", "Main"), [
        person(data, "first@example.com", "First"),
      ]),
      REQUEST,
    );
    expect(await participantsOf(data.event.uuid)).toHaveLength(2);

    await expect(
      service.formSubmit(
        data.event.slug,
        data.form.uuid,
        submission(person(data, "late@example.com", "Late"), []),
        REQUEST,
      ),
    ).rejects.toThrow(/The event is full, registration is closed/);
  });

  it("rejects the same email used twice in one submission", async () => {
    const data = await setup();

    await expect(
      service.formSubmit(
        data.event.slug,
        data.form.uuid,
        submission(person(data, "main@example.com", "Main"), [
          person(data, "MAIN@example.com", "First"),
        ]),
        REQUEST,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("reports taken companion emails and registers no one", async () => {
    const data = await setup();
    await service.formSubmit(
      data.event.slug,
      data.form.uuid,
      submission(person(data, "taken@example.com", "Taken"), []),
      REQUEST,
    );

    const error: unknown = await service
      .formSubmit(
        data.event.slug,
        data.form.uuid,
        submission(person(data, "main@example.com", "Main"), [
          person(data, "taken@example.com", "First"),
        ]),
        REQUEST,
      )
      .catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      takenEmails: ["taken@example.com"],
    });
    expect(await participantsOf(data.event.uuid)).toHaveLength(1);
  });

  it("signs the whole group in to a table when it has room", async () => {
    const data = await setup({ tableCapacity: 2 });

    await service.formSubmit(
      data.event.slug,
      data.form.uuid,
      submission(person(data, "main@example.com", "Main", true), [
        person(data, "first@example.com", "First", true),
      ]),
      REQUEST,
    );

    const participants = await participantsOf(data.event.uuid);
    expect(participants).toHaveLength(2);
    for (const participant of participants) {
      expect(
        participant.attributes.find(
          (attribute) => attribute.attributeUuid === data.tableAttribute.uuid,
        )?.value,
      ).toEqual([data.table.uuid]);
    }
  });

  it("rolls back the whole group when the table has no room for a companion", async () => {
    const data = await setup({ tableCapacity: 1 });

    await expect(
      service.formSubmit(
        data.event.slug,
        data.form.uuid,
        submission(person(data, "main@example.com", "Main", true), [
          person(data, "first@example.com", "First", true),
        ]),
        REQUEST,
      ),
    ).rejects.toThrow(/full capacity/);
    expect(await participantsOf(data.event.uuid)).toHaveLength(0);
    expect(emit).not.toHaveBeenCalled();
  });

  async function registerGroup(data: Setup, mainEmail: string) {
    const registered = await service.formSubmit(
      data.event.slug,
      data.form.uuid,
      submission(person(data, mainEmail, "Main"), [
        person(data, `first-${mainEmail}`, "First"),
        person(data, `second-${mainEmail}`, "Second"),
      ]),
      REQUEST,
    );
    const tableForm = await prisma.form.create({
      data: {
        name: "Table choice",
        eventUuid: data.event.uuid,
        isOpen: true,
        formDefinitions: {
          create: [
            {
              attributeUuid: data.tableAttribute.uuid,
              isRequired: true,
              order: 1,
            },
          ],
        },
      },
    });
    const { editToken } = await prisma.participant.findUniqueOrThrow({
      where: { uuid: registered.uuid },
      select: { editToken: true },
    });
    emit.mockClear();
    return { registered, editToken, tableForm };
  }

  function tableAnswer(data: Setup) {
    return [
      { attributeUuid: data.tableAttribute.uuid, value: [data.table.uuid] },
    ];
  }

  async function tableOf(data: Setup, participantUuid: string) {
    const row = await prisma.participantAttribute.findUnique({
      where: {
        participantUuid_attributeUuid: {
          participantUuid,
          attributeUuid: data.tableAttribute.uuid,
        },
      },
    });
    return row?.value ?? null;
  }

  type Table = "A" | "B";
  type Person = "main" | "first" | "second";
  type Seats = Partial<Record<Person, Table>>;

  interface SeatsOptions {
    capacity: Record<Table, number>;
    seats: Seats;
    strangers?: Partial<Record<Table, number>>;
  }
  interface SeatsScenario extends SeatsOptions {
    name: string;
    submitted: Seats;
  }

  /** A registered group and two tables, with the given people (and strangers) already seated */
  async function setupSeats(options: SeatsOptions) {
    const data = await setup({ tableCapacity: options.capacity.A });
    const secondTable = await prisma.block.create({
      data: {
        name: "Table 2",
        attributeUuid: data.tableAttribute.uuid,
        parentUuid: data.table.parentUuid,
        capacity: options.capacity.B,
      },
    });
    const tables = { A: data.table.uuid, B: secondTable.uuid };
    const { registered, editToken, tableForm } = await registerGroup(
      data,
      "main@example.com",
    );
    const companionOf = (email: string) =>
      registered.companions?.find((companion) => companion.email === email)
        ?.uuid ?? "";
    const people = {
      main: registered.uuid,
      first: companionOf("first-main@example.com"),
      second: companionOf("second-main@example.com"),
    };
    const answer = (table: Table) => ({
      attributeUuid: data.tableAttribute.uuid,
      value: [tables[table]],
    });

    for (const [name, table] of Object.entries(options.seats)) {
      await prisma.participantAttribute.create({
        data: { participantUuid: people[name as Person], ...answer(table) },
      });
    }
    for (const [table, count] of Object.entries(options.strangers ?? {})) {
      for (let index = 0; index < count; index++) {
        await prisma.participant.create({
          data: {
            email: `stranger-${table}-${String(index)}@example.com`,
            eventUuid: data.event.uuid,
            attributes: { create: answer(table as Table) },
          },
        });
      }
    }

    async function submitSeats({ main, ...companions }: Seats) {
      return service.formSubmit(
        data.event.slug,
        tableForm.uuid,
        {
          editToken,
          attributes: main === undefined ? [] : [answer(main)],
          companions: Object.entries(companions).map(([name, table]) => ({
            participantId: people[name as Person],
            attributes: [answer(table)],
          })),
          "cf-turnstile-response": "token",
        },
        REQUEST,
      );
    }

    async function getSeats() {
      const seats: Seats = {};
      for (const [name, uuid] of Object.entries(people)) {
        const value = await tableOf(data, uuid);
        if (value !== null) {
          const [blockUuid] = value as string[];
          seats[name as Person] = blockUuid === tables.A ? "A" : "B";
        }
      }
      return seats;
    }

    return { submitSeats, getSeats };
  }

  describe("later forms", () => {
    it("signs the participant and their companions in to a table at once", async () => {
      const data = await setup({ tableCapacity: 4 });
      const { registered, editToken, tableForm } = await registerGroup(
        data,
        "main@example.com",
      );
      const companions = registered.companions ?? [];

      const result = await service.formSubmit(
        data.event.slug,
        tableForm.uuid,
        {
          editToken,
          attributes: tableAnswer(data),
          companions: companions.map((companion) => ({
            participantId: companion.uuid,
            attributes: tableAnswer(data),
          })),
          "cf-turnstile-response": "token",
        },
        REQUEST,
      );

      expect(result.companions).toHaveLength(2);
      for (const uuid of [registered.uuid, ...companions.map((c) => c.uuid)]) {
        expect(await tableOf(data, uuid)).toEqual([data.table.uuid]);
      }
      expect(
        emit.mock.calls.filter(([name]) => name === FORM_FILLED_EVENT),
      ).toHaveLength(1);
    });

    it("rolls back the whole group when the table has no room for everyone", async () => {
      const data = await setup({ tableCapacity: 2 });
      const { registered, editToken, tableForm } = await registerGroup(
        data,
        "main@example.com",
      );
      const companions = registered.companions ?? [];

      await expect(
        service.formSubmit(
          data.event.slug,
          tableForm.uuid,
          {
            editToken,
            attributes: tableAnswer(data),
            companions: companions.map((companion) => ({
              participantId: companion.uuid,
              attributes: tableAnswer(data),
            })),
            "cf-turnstile-response": "token",
          },
          REQUEST,
        ),
      ).rejects.toThrow(/full capacity/);

      for (const uuid of [registered.uuid, ...companions.map((c) => c.uuid)]) {
        expect(await tableOf(data, uuid)).toBeNull();
      }
      expect(emit).not.toHaveBeenCalled();
    });

    it("rejects people who are not the participant's companions", async () => {
      const data = await setup({ tableCapacity: 10 });
      const first = await registerGroup(data, "first@example.com");
      const second = await service.formSubmit(
        data.event.slug,
        data.form.uuid,
        submission(person(data, "stranger@example.com", "Stranger"), []),
        REQUEST,
      );

      await expect(
        service.formSubmit(
          data.event.slug,
          first.tableForm.uuid,
          {
            editToken: first.editToken,
            attributes: tableAnswer(data),
            companions: [
              { participantId: second.uuid, attributes: tableAnswer(data) },
            ],
            "cf-turnstile-response": "token",
          },
          REQUEST,
        ),
      ).rejects.toThrow(/own companions/);
      expect(await tableOf(data, second.uuid)).toBeNull();
    });

    describe("table capacity is checked for the final state of the group", () => {
      it.each<SeatsScenario>([
        {
          name: "1: companions join the table the participant leaves",
          capacity: { A: 2, B: 2 },
          seats: { main: "A" },
          submitted: { main: "B", first: "A", second: "A" },
        },
        {
          name: "2: the participant takes the place a companion leaves",
          capacity: { A: 1, B: 1 },
          seats: { first: "A" },
          submitted: { main: "A", first: "B" },
        },
        {
          name: "3: the participant and a companion swap places",
          capacity: { A: 1, B: 1 },
          seats: { main: "A", first: "B" },
          submitted: { main: "B", first: "A" },
        },
        {
          name: "6: a person already at an over-capacity table stays there",
          capacity: { A: 1, B: 1 },
          seats: { main: "A" },
          strangers: { A: 2 },
          submitted: { main: "A", first: "B" },
        },
      ])("accepts $name", async ({ submitted, ...options }) => {
        const { submitSeats, getSeats } = await setupSeats(options);

        await submitSeats(submitted);

        expect(await getSeats()).toEqual(submitted);
      });

      it.each<SeatsScenario>([
        {
          name: "4: joining a full table that nobody in the group leaves",
          capacity: { A: 2, B: 1 },
          seats: { main: "A", first: "A" },
          strangers: { B: 1 },
          submitted: { main: "B", first: "A" },
        },
        {
          name: "5: replacing a person at an over-capacity table",
          capacity: { A: 1, B: 5 },
          seats: { main: "A", first: "B" },
          strangers: { A: 2 },
          submitted: { main: "B", first: "A" },
        },
      ])("rejects $name", async ({ submitted, ...options }) => {
        const { submitSeats, getSeats } = await setupSeats(options);

        await expect(submitSeats(submitted)).rejects.toThrow(/full capacity/);

        expect(await getSeats()).toEqual(options.seats);
        expect(emit).not.toHaveBeenCalled();
      });
    });

    it("lets groups pick the same tables in a different order at once", async () => {
      const data = await setup({ tableCapacity: 100 });
      const secondTable = await prisma.block.create({
        data: {
          name: "Table 2",
          attributeUuid: data.tableAttribute.uuid,
          parentUuid: data.table.parentUuid,
          capacity: 100,
        },
      });
      const groups: Awaited<ReturnType<typeof registerGroup>>[] = [];
      for (let index = 0; index < 6; index++) {
        groups.push(
          await registerGroup(data, `main${String(index)}@example.com`),
        );
      }

      const results = await Promise.allSettled(
        groups.map(async ({ registered, editToken, tableForm }, index) => {
          const tables = [data.table.uuid, secondTable.uuid];
          const [own, theirs] = index % 2 === 0 ? tables : tables.toReversed();
          return service.formSubmit(
            data.event.slug,
            tableForm.uuid,
            {
              editToken,
              attributes: [
                { attributeUuid: data.tableAttribute.uuid, value: [own] },
              ],
              companions: (registered.companions ?? []).map((companion) => ({
                participantId: companion.uuid,
                attributes: [
                  { attributeUuid: data.tableAttribute.uuid, value: [theirs] },
                ],
              })),
              "cf-turnstile-response": "token",
            },
            REQUEST,
          );
        }),
      );

      expect(results.map((result) => result.status)).toEqual(
        groups.map(() => "fulfilled"),
      );
    });
  });

  it("registers everyone when many people submit at the same moment", async () => {
    const data = await setup({ participantsLimit: 60 });

    const results = await Promise.allSettled(
      Array.from({ length: 50 }, async (_, index) =>
        service.formSubmit(
          data.event.slug,
          data.form.uuid,
          submission(
            person(data, `person${String(index)}@example.com`, "Person", true),
            [],
          ),
          REQUEST,
        ),
      ),
    );

    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(0);
    expect(await participantsOf(data.event.uuid)).toHaveLength(50);
  });

  it("does not exceed the participants limit under concurrent registrations", async () => {
    const data = await setup({ participantsLimit: 5 });

    await Promise.allSettled(
      Array.from({ length: 12 }, async (_, index) =>
        service.formSubmit(
          data.event.slug,
          data.form.uuid,
          submission(person(data, `main${String(index)}@example.com`, "Main"), [
            person(data, `companion${String(index)}@example.com`, "Companion"),
          ]),
          REQUEST,
        ),
      ),
    );

    expect(await participantsOf(data.event.uuid)).toHaveLength(4);
  });

  it("does not treat an underscore in an email as a wildcard", async () => {
    const data = await setup();
    await service.formSubmit(
      data.event.slug,
      data.form.uuid,
      submission(person(data, "axb@example.com", "First"), []),
      REQUEST,
    );

    await service.formSubmit(
      data.event.slug,
      data.form.uuid,
      submission(person(data, "a_b@example.com", "Second"), []),
      REQUEST,
    );

    expect(await participantsOf(data.event.uuid)).toHaveLength(2);
  });
});
