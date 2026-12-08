import { isUUID } from "class-validator";
import { randomUUID } from "node:crypto";
import { normalizeParticipantAttributeValue } from "src/attributes/attribute-value-normalizer";
import { participantActor } from "src/audit-log/audit-actor";
import {
  AuditAction,
  AuditEntityType,
} from "src/audit-log/audit-log.constants";
import { AuditLogService } from "src/audit-log/audit-log.service";
import type {
  AuditActor,
  AuditChange,
  AuditEntry,
} from "src/audit-log/audit-log.types";
import { PageMetaDto } from "src/common/dto/page-meta.dto";
import { PageDto } from "src/common/dto/page.dto";
import { AttributeChangedEvent } from "src/common/events/attribute-changed.event";
import {
  ATTRIBUTE_CHANGED_EVENT,
  PARTICIPANT_DELETED_EVENT,
  PARTICIPANT_REGISTERED_EVENT,
} from "src/common/events/event-names.constants";
import { ParticipantDeletedEvent } from "src/common/events/participant-deleted.event";
import { ParticipantRegisteredEvent } from "src/common/events/participant-registered.event";
import {
  Attribute,
  AttributeType,
  EmailTemplate,
  LogTrigger,
  ParticipantAttribute,
  ParticipantConsent,
  ParticipantEmailStatus,
  Prisma,
  Participant as PrismaParticipant,
} from "src/generated/prisma/client";
import { PrismaService } from "src/prisma/prisma.service";
import { parseSortInput } from "src/common/utils/prisma.utility";
import { StorageService } from "src/storage/storage.service";

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";

import {
  ParticipantAttributeDto,
  ParticipantCreateDto,
} from "./dto/participant-create.dto";
import { ParticipantListingDto } from "./dto/participant-listing.dto";
import { ParticipantUpdateDto } from "./dto/participant-update.dto";
import { Participant } from "./entities/participant.entity";

type ParticipantWithRelations = PrismaParticipant & {
  attributes?: (ParticipantAttribute & {
    attribute?: Attribute;
  })[];
  emails?: (ParticipantEmailStatus & {
    email?: EmailTemplate | null;
  })[];
  consent?: ParticipantConsent | null;
};

const FILE_LIKE_ATTRIBUTE_TYPES: AttributeType[] = [
  AttributeType.file,
  AttributeType.drawing,
];

function isFileLikeAttributeType(
  type: AttributeType | null | undefined,
): boolean {
  return type != null && FILE_LIKE_ATTRIBUTE_TYPES.includes(type);
}

const PARTICIPANT_SORT_FIELDS = ["email", "createdAt"];

const SEARCHABLE_TEXT_ATTRIBUTE_TYPES: AttributeType[] = [
  AttributeType.text,
  AttributeType.textArea,
  AttributeType.email,
  AttributeType.tel,
  AttributeType.select,
  AttributeType.color,
];

function isListingFilterValue(
  value: unknown,
): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function toSortText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

// Empty values always go last, regardless of direction
function compareSortValues(
  a: unknown,
  b: unknown,
  direction: "asc" | "desc",
): number {
  const aEmpty = a == null || a === "";
  const bEmpty = b == null || b === "";
  if (aEmpty || bEmpty) {
    return Number(aEmpty) - Number(bEmpty);
  }

  const result =
    a instanceof Date && b instanceof Date
      ? a.getTime() - b.getTime()
      : (typeof a === "number" || typeof a === "boolean") &&
          typeof a === typeof b
        ? Number(a) - Number(b)
        : toSortText(a).localeCompare(toSortText(b), "pl", {
            numeric: true,
            sensitivity: "base",
          });
  return direction === "desc" ? -result : result;
}

export interface ParticipantCreationAudit {
  actor: AuditActor;
  action:
    | typeof AuditAction.ParticipantCreated
    | typeof AuditAction.ParticipantImported;
  correlationId?: string;
}

function toAuditValue(value: unknown): Prisma.JsonValue {
  if (
    value === undefined ||
    value === null ||
    value === Prisma.JsonNull ||
    value === Prisma.DbNull
  ) {
    return null;
  }
  return value as Prisma.JsonValue;
}

export interface ParticipantConsentInput {
  givenAt: Date;
  termsAccepted: boolean;
  ip: string;
  userAgent: string | null;
}

@Injectable()
export class ParticipantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
    private readonly auditLog: AuditLogService,
  ) {}

  private mapToEntity(participant: ParticipantWithRelations): Participant {
    return {
      uuid: participant.uuid,
      email: participant.email,
      createdAt: participant.createdAt,
      attributes:
        participant.attributes?.map((attribute) => ({
          uuid: attribute.attributeUuid,
          name: attribute.attribute?.name ?? "",
          value:
            isFileLikeAttributeType(attribute.attribute?.type) &&
            typeof attribute.value === "string" &&
            attribute.value.length > 0
              ? this.storageService.getUrl(
                  this.configService.getOrThrow("S3_BUCKET_FORMS"),
                  attribute.value,
                )
              : attribute.value,
          createdAt: attribute.createdAt,
          updatedAt: attribute.updatedAt,
        })) ?? [],
      emails: participant.emails?.map((emailStatus) => ({
        uuid: emailStatus.uuid,
        status: emailStatus.status,
        sendAt: emailStatus.sendAt,
        sendBy: emailStatus.sendBy,
        name: emailStatus.email?.name,
        content: emailStatus.email?.content,
        trigger: emailStatus.email?.trigger,
        triggerConfig: emailStatus.email?.triggerConfig,
      })),
      ...(participant.consent === undefined
        ? {}
        : {
            gdprConsent: participant.consent !== null,
            gdprConsentAt: participant.consent?.gdprConsentedAt ?? null,
          }),
    };
  }

  private resolveUntrustedFileValue(
    attributeUuid: string,
    rawValue: unknown,
    currentValue: Prisma.JsonValue | null,
  ): unknown {
    if (rawValue == null || rawValue === "") {
      return rawValue;
    }

    if (typeof rawValue !== "string") {
      throw new BadRequestException(
        `Attribute ${attributeUuid} must be a string value.`,
      );
    }

    const bucket = this.configService.getOrThrow<string>("S3_BUCKET_FORMS");
    const strippedValue = this.storageService.extractKey(bucket, rawValue);
    const strippedCurrentValue =
      typeof currentValue === "string"
        ? this.storageService.extractKey(bucket, currentValue)
        : null;

    if (
      strippedCurrentValue == null ||
      strippedValue !== strippedCurrentValue
    ) {
      throw new BadRequestException(
        `Attribute ${attributeUuid} cannot be set to a new value directly; upload a new file through a form instead.`,
      );
    }

    return strippedValue;
  }

  private async prepareAttributesForSave(
    eventUuid: string,
    participantAttributes?: ParticipantAttributeDto[],
    options: {
      trustedFileValues?: boolean;
      currentParticipantUuid?: string;
    } = {},
  ): Promise<
    Prisma.ParticipantAttributeUncheckedCreateWithoutParticipantInput[]
  > {
    if (participantAttributes == null || participantAttributes.length === 0) {
      return [];
    }

    const { trustedFileValues = false, currentParticipantUuid } = options;

    const attributeUuids = participantAttributes.map(
      (attribute) => attribute.attributeUuid,
    );
    const eventAttributes = await this.prisma.attribute.findMany({
      where: {
        uuid: { in: attributeUuids },
        eventUuid,
      },
      select: { uuid: true, type: true, config: true },
    });

    const validAttributeMap = new Map<
      string,
      {
        type: AttributeType;
        config: Prisma.JsonValue | null;
      }
    >();
    for (const attribute of eventAttributes) {
      validAttributeMap.set(attribute.uuid, {
        type: attribute.type,
        config: attribute.config,
      });
    }

    let currentFileValues: Map<string, Prisma.JsonValue> | null = null;
    if (!trustedFileValues && currentParticipantUuid !== undefined) {
      const fileAttributeUuids = participantAttributes
        .filter((attribute) =>
          isFileLikeAttributeType(
            validAttributeMap.get(attribute.attributeUuid)?.type,
          ),
        )
        .map((attribute) => attribute.attributeUuid);

      if (fileAttributeUuids.length > 0) {
        const existingValues = await this.prisma.participantAttribute.findMany({
          where: {
            participantUuid: currentParticipantUuid,
            attributeUuid: { in: fileAttributeUuids },
          },
          select: { attributeUuid: true, value: true },
        });
        currentFileValues = new Map(
          existingValues.map((existing) => [
            existing.attributeUuid,
            existing.value,
          ]),
        );
      }
    }

    const transformedAttributes: Prisma.ParticipantAttributeUncheckedCreateWithoutParticipantInput[] =
      [];

    for (const attribute of participantAttributes) {
      const matchingAttribute = validAttributeMap.get(attribute.attributeUuid);
      if (matchingAttribute == null) {
        continue;
      }

      const valueToNormalize =
        isFileLikeAttributeType(matchingAttribute.type) && !trustedFileValues
          ? this.resolveUntrustedFileValue(
              attribute.attributeUuid,
              attribute.value,
              currentFileValues?.get(attribute.attributeUuid) ?? null,
            )
          : attribute.value;

      const valueToSave = await normalizeParticipantAttributeValue(
        this.prisma,
        {
          attributeUuid: attribute.attributeUuid,
          type: matchingAttribute.type,
          config: matchingAttribute.config,
        },
        valueToNormalize,
      );

      transformedAttributes.push({
        attributeUuid: attribute.attributeUuid,
        value: valueToSave,
      });
    }

    return transformedAttributes;
  }

  async create(
    eventUuid: string,
    createDto: ParticipantCreateDto,
    actor: AuditActor,
  ): Promise<Participant> {
    return this.register(
      eventUuid,
      createDto.email,
      createDto.participantAttributes,
      { audit: { actor, action: AuditAction.ParticipantCreated } },
    );
  }

  async register(
    eventUuid: string,
    email: string,
    participantAttributes?: ParticipantAttributeDto[],
    options: {
      trustedFileValues?: boolean;
      consent?: ParticipantConsentInput;
      audit?: ParticipantCreationAudit;
    } = {},
  ): Promise<Participant> {
    try {
      const participant = await this.prisma.$transaction(async (tx) => {
        const event = await tx.event.findUnique({ where: { uuid: eventUuid } });
        if (event == null) {
          throw new NotFoundException(`Event NOT FOUND`);
        }

        const attributesToCreate = await this.prepareAttributesForSave(
          eventUuid,
          participantAttributes,
          { trustedFileValues: options.trustedFileValues },
        );

        const createdParticipant = await tx.participant.create({
          data: {
            email,
            eventUuid,
            attributes: {
              create: attributesToCreate,
            },
            ...(options.consent === undefined
              ? {}
              : {
                  consent: {
                    create: {
                      gdprConsentedAt: options.consent.givenAt,
                      termsAcceptedAt: options.consent.termsAccepted
                        ? options.consent.givenAt
                        : null,
                      ip: options.consent.ip,
                      userAgent: options.consent.userAgent,
                      dataRecipientsSnapshot: event.dataRecipients,
                    },
                  },
                }),
          },
          include: {
            attributes: {
              include: { attribute: true },
            },
          },
        });

        const attributeChanges = await this.auditLog.attributeValueChanges(
          tx,
          createdParticipant.attributes.map((attribute) => ({
            attribute: {
              uuid: attribute.attribute.uuid,
              name: attribute.attribute.name,
              type: attribute.attribute.type,
            },
            before: null,
            after: attribute.value,
          })),
        );

        await this.auditLog.record(tx, {
          eventUuid,
          action: options.audit?.action ?? AuditAction.ParticipantRegistered,
          actor: options.audit?.actor ?? participantActor(createdParticipant),
          entityType: AuditEntityType.Participant,
          entityUuid: createdParticipant.uuid,
          entityLabel: createdParticipant.email,
          changes: [
            { kind: "value", field: "email", from: null, to: email },
            ...attributeChanges,
          ],
          correlationId: options.audit?.correlationId,
        });

        return this.mapToEntity(createdParticipant);
      });

      this.eventEmitter.emit(
        PARTICIPANT_REGISTERED_EVENT,
        new ParticipantRegisteredEvent(participant.uuid, eventUuid),
      );

      return participant;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ConflictException(
          "Participant with this email already exists in this event.",
        );
      }
      throw error;
    }
  }

  async update(
    eventUuid: string,
    participantUuid: string,
    updateDto: ParticipantUpdateDto,
    options: { trustedFileValues?: boolean; actor: AuditActor },
  ): Promise<Participant> {
    const { participantAttributes, ...updates } = updateDto;
    const { actor: requestedActor } = options;

    const participant = await this.prisma.participant.findUnique({
      where: { uuid: participantUuid },
    });

    if (participant?.eventUuid !== eventUuid) {
      throw new NotFoundException("Participant not found in this event");
    }

    const actor: AuditActor =
      requestedActor.type === LogTrigger.PARTICIPANT &&
      requestedActor.name === undefined
        ? { ...requestedActor, name: participant.email }
        : requestedActor;

    try {
      const fileKeysToDelete: string[] = [];
      let savedAttributes: Prisma.ParticipantAttributeUncheckedCreateWithoutParticipantInput[] =
        [];
      const result = await this.prisma.$transaction(async (tx) => {
        const dataToUpdate: Prisma.ParticipantUpdateInput = { ...updates };
        const changes: AuditChange[] = this.auditLog.fieldChanges(
          { email: participant.email },
          { email: updates.email ?? participant.email },
          ["email"],
        );

        if (participantAttributes !== undefined) {
          const attributesToSave = await this.prepareAttributesForSave(
            eventUuid,
            participantAttributes,
            {
              trustedFileValues: options.trustedFileValues,
              currentParticipantUuid: participantUuid,
            },
          );
          savedAttributes = attributesToSave;

          const attributeUuidsToUpdate = attributesToSave.map(
            (a) => a.attributeUuid,
          );

          if (attributeUuidsToUpdate.length > 0) {
            const existingAttributes = await tx.participantAttribute.findMany({
              where: {
                participantUuid,
                attributeUuid: { in: attributeUuidsToUpdate },
              },
              select: { attributeUuid: true, value: true },
            });
            const previousValues = new Map(
              existingAttributes.map((attribute) => [
                attribute.attributeUuid,
                attribute.value,
              ]),
            );
            const attributeReferences = await tx.attribute.findMany({
              where: { uuid: { in: attributeUuidsToUpdate } },
              select: { uuid: true, name: true, type: true },
            });
            changes.push(
              ...(await this.auditLog.attributeValueChanges(
                tx,
                attributeReferences.map((attribute) => ({
                  attribute,
                  before: previousValues.get(attribute.uuid) ?? null,
                  after: toAuditValue(
                    attributesToSave.find(
                      (saved) => saved.attributeUuid === attribute.uuid,
                    )?.value,
                  ),
                })),
              )),
            );

            const existingFileAttributes =
              await tx.participantAttribute.findMany({
                where: {
                  participantUuid,
                  attributeUuid: { in: attributeUuidsToUpdate },
                  attribute: { type: { in: FILE_LIKE_ATTRIBUTE_TYPES } },
                },
              });

            const newValueByAttributeUuid = new Map(
              attributesToSave.map((attribute) => [
                attribute.attributeUuid,
                attribute.value,
              ]),
            );

            await tx.participantAttribute.deleteMany({
              where: {
                participantUuid,
                attributeUuid: { in: attributeUuidsToUpdate },
              },
            });

            for (const attribute of existingFileAttributes) {
              if (
                typeof attribute.value === "string" &&
                attribute.value.length > 0 &&
                attribute.value !==
                  newValueByAttributeUuid.get(attribute.attributeUuid)
              ) {
                fileKeysToDelete.push(attribute.value);
              }
            }
          }

          dataToUpdate.attributes = {
            create: attributesToSave,
          };
        }

        const updatedParticipant = await tx.participant.update({
          where: { uuid: participantUuid },
          data: dataToUpdate,
          include: {
            attributes: {
              include: { attribute: true },
            },
          },
        });

        if (changes.length > 0) {
          await this.auditLog.record(tx, {
            eventUuid,
            action: AuditAction.ParticipantUpdated,
            actor,
            entityType: AuditEntityType.Participant,
            entityUuid: participantUuid,
            entityLabel: updatedParticipant.email,
            changes,
          });
        }

        return this.mapToEntity(updatedParticipant);
      });

      if (fileKeysToDelete.length > 0) {
        const bucket = this.configService.getOrThrow<string>("S3_BUCKET_FORMS");
        for (const key of fileKeysToDelete) {
          await this.storageService.delete(
            bucket,
            this.storageService.extractKey(bucket, key),
          );
        }
      }

      for (const attribute of savedAttributes) {
        const emittedValue =
          attribute.value == null ||
          attribute.value === Prisma.JsonNull ||
          attribute.value === Prisma.DbNull
            ? null
            : (attribute.value as Prisma.JsonValue);

        this.eventEmitter.emit(
          ATTRIBUTE_CHANGED_EVENT,
          new AttributeChangedEvent(
            attribute.attributeUuid,
            participantUuid,
            eventUuid,
            emittedValue,
          ),
        );
      }

      return result;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ConflictException(
          "Participant with this email already exists in this event.",
        );
      }
      throw error;
    }
  }

  async remove(eventUuid: string, participantUuid: string, actor: AuditActor) {
    const participant = await this.prisma.participant.findFirst({
      where: { uuid: participantUuid, eventUuid },
      include: {
        attributes: {
          include: { attribute: true },
        },
      },
    });

    if (participant == null) {
      throw new NotFoundException("Participant not found");
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.participant.delete({ where: { uuid: participantUuid } });
      await this.auditLog.record(tx, {
        eventUuid,
        action: AuditAction.ParticipantDeleted,
        actor,
        entityType: AuditEntityType.Participant,
        entityUuid: participantUuid,
        entityLabel: participant.email,
        changes: [
          { kind: "value", field: "email", from: participant.email, to: null },
        ],
      });
    });

    this.eventEmitter.emit(
      PARTICIPANT_DELETED_EVENT,
      new ParticipantDeletedEvent(
        {
          uuid: participant.uuid,
          email: participant.email,
          createdAt: participant.createdAt,
          updatedAt: participant.updatedAt,
          attributes: participant.attributes.map((attribute) => ({
            attributeUuid: attribute.attributeUuid,
            value: attribute.value,
          })),
        },
        eventUuid,
      ),
    );

    const bucket = this.configService.getOrThrow<string>("S3_BUCKET_FORMS");
    for (const attribute of participant.attributes) {
      if (
        typeof attribute.value === "string" &&
        attribute.value.length > 0 &&
        isFileLikeAttributeType(attribute.attribute.type)
      ) {
        await this.storageService.delete(
          bucket,
          this.storageService.extractKey(bucket, attribute.value),
        );
      }
    }
  }

  async removeMany(
    eventUuid: string,
    participantsToUnregisterIds: string[],
    actor: AuditActor,
  ) {
    const correlationId = randomUUID();
    const participants = await this.prisma.$transaction(async (tx) => {
      const found = await tx.participant.findMany({
        where: { uuid: { in: participantsToUnregisterIds }, eventUuid },
        include: {
          attributes: {
            include: { attribute: true },
          },
        },
      });
      const { count } = await tx.participant.deleteMany({
        where: {
          uuid: { in: found.map((participant) => participant.uuid) },
          eventUuid,
        },
      });
      if (count !== found.length) {
        throw new ConflictException(
          "Participants were modified concurrently, try again",
        );
      }
      await this.auditLog.recordMany(
        tx,
        found.map((participant) => ({
          eventUuid,
          action: AuditAction.ParticipantDeleted,
          actor,
          entityType: AuditEntityType.Participant,
          entityUuid: participant.uuid,
          entityLabel: participant.email,
          changes: [
            {
              kind: "value" as const,
              field: "email",
              from: participant.email,
              to: null,
            },
          ],
          correlationId,
        })),
      );
      return found;
    });

    for (const participant of participants) {
      this.eventEmitter.emit(
        PARTICIPANT_DELETED_EVENT,
        new ParticipantDeletedEvent(
          {
            uuid: participant.uuid,
            email: participant.email,
            createdAt: participant.createdAt,
            updatedAt: participant.updatedAt,
            attributes: participant.attributes.map((attribute) => ({
              attributeUuid: attribute.attributeUuid,
              value: attribute.value,
            })),
          },
          eventUuid,
        ),
      );
    }

    const bucket = this.configService.getOrThrow<string>("S3_BUCKET_FORMS");
    for (const participant of participants) {
      for (const attribute of participant.attributes) {
        if (
          typeof attribute.value === "string" &&
          attribute.value.length > 0 &&
          isFileLikeAttributeType(attribute.attribute.type)
        ) {
          await this.storageService.delete(
            bucket,
            this.storageService.extractKey(bucket, attribute.value),
          );
        }
      }
    }
  }

  async findAll(
    eventUuid: string,
    query: ParticipantListingDto,
  ): Promise<PageDto<Participant>> {
    const {
      skip,
      take = 10,
      bonusAttributes: bonus_attributes,
      filters,
      search,
      sort,
    } = query;

    let parsedFilters: unknown = filters ?? {};
    if (typeof filters === "string") {
      if (filters.length > 2000) {
        throw new BadRequestException("Filters string is too long");
      }
      try {
        parsedFilters = JSON.parse(filters);
      } catch {
        throw new BadRequestException("Invalid filters JSON");
      }
    }
    if (
      typeof parsedFilters !== "object" ||
      parsedFilters === null ||
      Array.isArray(parsedFilters)
    ) {
      throw new BadRequestException("Invalid filters JSON");
    }

    // Values in one column are OR-ed, columns are AND-ed;
    // null and "" match empty or missing values
    const conditions: Prisma.ParticipantWhereInput[] = [];
    for (const [attributeUuid, rawValue] of Object.entries(parsedFilters)) {
      const values: unknown[] = Array.isArray(rawValue)
        ? (rawValue as unknown[])
        : [rawValue];
      if (!isUUID(attributeUuid) || values.length === 0) {
        continue;
      }
      if (!values.every((value) => isListingFilterValue(value))) {
        throw new BadRequestException(
          `Invalid filter value for attribute ${attributeUuid}`,
        );
      }
      conditions.push({
        OR: values.flatMap((value): Prisma.ParticipantWhereInput[] =>
          value === null || value === ""
            ? [
                { attributes: { none: { attributeUuid } } },
                {
                  attributes: {
                    some: { attributeUuid, value: { equals: Prisma.AnyNull } },
                  },
                },
                {
                  attributes: {
                    some: { attributeUuid, value: { equals: "" } },
                  },
                },
              ]
            : [
                {
                  attributes: {
                    some: { attributeUuid, value: { equals: value } },
                  },
                },
                {
                  attributes: {
                    some: { attributeUuid, value: { array_contains: [value] } },
                  },
                },
              ],
        ),
      });
    }
    if (search !== undefined && search !== "") {
      conditions.push({
        OR: [
          { email: { contains: search, mode: "insensitive" } },
          {
            attributes: {
              some: {
                attribute: { type: { in: SEARCHABLE_TEXT_ATTRIBUTE_TYPES } },
                value: { string_contains: search },
              },
            },
          },
          ...(Number.isFinite(Number(search))
            ? [
                {
                  attributes: {
                    some: {
                      attribute: { type: AttributeType.number },
                      value: { equals: Number(search) },
                    },
                  },
                },
              ]
            : []),
        ],
      });
    }
    const where: Prisma.ParticipantWhereInput = { eventUuid, AND: conditions };

    const normalizedSort = sort?.replaceAll(" ", "");
    const attributeSortUuids = (normalizedSort ?? "")
      .split(",")
      .map((pair) => pair.split(":")[0])
      .filter((field) => isUUID(field));
    const orderBy = parseSortInput(normalizedSort, [
      ...PARTICIPANT_SORT_FIELDS,
      ...attributeSortUuids,
    ]);
    if (orderBy.length === 0) {
      orderBy.push({ createdAt: "asc" });
    }
    orderBy.push({ uuid: "asc" });

    const bonusAttributesArray =
      bonus_attributes == null ? [] : bonus_attributes.split(",");

    const include = {
      attributes: {
        where: {
          attribute: {
            OR: [
              { showInList: true },
              { type: AttributeType.block },
              ...(bonusAttributesArray.length > 0
                ? [{ uuid: { in: bonusAttributesArray } }]
                : []),
            ],
          },
        },
        include: { attribute: true },
      },
      consent: true,
    } satisfies Prisma.ParticipantInclude;

    if (attributeSortUuids.length === 0) {
      const [itemCount, participants] = await this.prisma.$transaction([
        this.prisma.participant.count({ where }),
        this.prisma.participant.findMany({
          where,
          skip,
          take,
          orderBy,
          include,
        }),
      ]);

      const pageMetaDto = new PageMetaDto({ itemCount, pageOptionsDto: query });
      return new PageDto(
        participants.map((participant) => this.mapToEntity(participant)),
        pageMetaDto,
      );
    }

    // Prisma cannot order by a JSON value of a related row:
    // sort lightweight rows here, then load only the requested page
    const rows = await this.prisma.participant.findMany({
      where,
      select: {
        uuid: true,
        email: true,
        createdAt: true,
        attributes: {
          where: { attributeUuid: { in: attributeSortUuids } },
          select: { attributeUuid: true, value: true },
        },
      },
    });
    const sortValue = (row: (typeof rows)[number], field: string): unknown =>
      field === "uuid" || field === "email" || field === "createdAt"
        ? row[field]
        : row.attributes.find((attribute) => attribute.attributeUuid === field)
            ?.value;
    rows.sort((a, b) => {
      for (const entry of orderBy) {
        const [field, direction] = Object.entries(entry)[0];
        // uuid tie-breaker compared like Postgres does, not with the locale collation
        const result =
          field === "uuid"
            ? Number(a.uuid > b.uuid) - Number(a.uuid < b.uuid)
            : compareSortValues(
                sortValue(a, field),
                sortValue(b, field),
                direction,
              );
        if (result !== 0) {
          return result;
        }
      }
      return 0;
    });

    const pageUuids = rows.slice(skip, skip + take).map((row) => row.uuid);
    const participants = await this.prisma.participant.findMany({
      where: { uuid: { in: pageUuids } },
      include,
    });

    const pageMetaDto = new PageMetaDto({
      itemCount: rows.length,
      pageOptionsDto: query,
    });
    return new PageDto(
      participants
        .toSorted(
          (a, b) => pageUuids.indexOf(a.uuid) - pageUuids.indexOf(b.uuid),
        )
        .map((participant) => this.mapToEntity(participant)),
      pageMetaDto,
    );
  }

  async findOne(
    eventUuid: string,
    participantUuid: string,
  ): Promise<Participant> {
    const participant = await this.prisma.participant.findFirst({
      where: { uuid: participantUuid, eventUuid },
      include: {
        attributes: {
          include: { attribute: true },
        },
        emails: {
          include: { email: true },
        },
        consent: true,
      },
    });

    if (participant == null) {
      throw new NotFoundException("Participant not found");
    }

    return this.mapToEntity(participant);
  }

  async findOnePublic(
    eventSlug: string,
    participantUuid: string,
    attributes: string[],
  ) {
    const participant = await this.prisma.participant.findFirst({
      where: {
        uuid: participantUuid,
        event: {
          slug: eventSlug,
        },
      },
      include: {
        attributes: {
          where: {
            attribute: { showInList: true },
            attributeUuid: {
              in: attributes.length > 0 ? attributes : undefined,
            },
          },
          include: {
            attribute: {},
          },
        },
      },
    });

    if (participant == null) {
      throw new NotFoundException("Participant not found");
    }

    const bucket = this.configService.getOrThrow<string>("S3_BUCKET_FORMS");
    return {
      ...participant,
      attributes: participant.attributes.map((attribute) => ({
        ...attribute,
        value:
          isFileLikeAttributeType(attribute.attribute.type) &&
          typeof attribute.value === "string" &&
          attribute.value.length > 0
            ? this.storageService.getUrl(bucket, attribute.value)
            : attribute.value,
      })),
    };
  }

  async bulkUpdateAttributes(
    eventUuid: string,
    attributeUuid: string,
    newValue: string | undefined,
    participantIds: string[],
    actor: AuditActor,
  ) {
    // Verify event and attribute
    const attribute = await this.prisma.attribute.findUnique({
      where: { uuid: attributeUuid },
    });

    if (attribute?.eventUuid !== eventUuid) {
      throw new NotFoundException("Attribute not found in this event");
    }

    // Verify all participants belong to the event
    const uniqueParticipantIds = [...new Set(participantIds)];
    const validParticipantsCount = await this.prisma.participant.count({
      where: {
        uuid: { in: uniqueParticipantIds },
        eventUuid,
      },
    });

    if (validParticipantsCount !== uniqueParticipantIds.length) {
      throw new BadRequestException(
        "One or more participants do not belong to this event",
      );
    }

    // Validate value using common logic
    const validatedAttributes = await this.prepareAttributesForSave(eventUuid, [
      { attributeUuid, value: newValue },
    ]);

    if (validatedAttributes.length === 0) {
      throw new BadRequestException("Invalid attribute or value");
    }

    const valueToSave = validatedAttributes[0].value;

    const fileKeysToDelete: string[] = [];

    await this.prisma.$transaction(async (tx) => {
      if (isFileLikeAttributeType(attribute.type)) {
        const existingFileAttributes = await tx.participantAttribute.findMany({
          where: {
            attributeUuid,
            participantUuid: { in: uniqueParticipantIds },
          },
        });

        const staleKeys = new Set(
          existingFileAttributes
            .map((existing) => existing.value)
            .filter(
              (value): value is string =>
                typeof value === "string" &&
                value.length > 0 &&
                value !== valueToSave,
            ),
        );
        fileKeysToDelete.push(...staleKeys);
      }

      const previousAttributes = await tx.participantAttribute.findMany({
        where: {
          attributeUuid,
          participantUuid: { in: uniqueParticipantIds },
        },
        select: { participantUuid: true, value: true },
      });
      const previousValues = new Map(
        previousAttributes.map((previous) => [
          previous.participantUuid,
          previous.value,
        ]),
      );
      const participantEmails = await tx.participant.findMany({
        where: { uuid: { in: uniqueParticipantIds } },
        select: { uuid: true, email: true },
      });
      const attributeRef = {
        uuid: attribute.uuid,
        name: attribute.name,
        type: attribute.type,
      };
      const correlationId = randomUUID();
      const allChanges = await this.auditLog.attributeValueChangesByInput(
        tx,
        participantEmails.map(({ uuid }) => ({
          attribute: attributeRef,
          before: previousValues.get(uuid) ?? null,
          after: toAuditValue(valueToSave),
        })),
      );
      const auditEntries: AuditEntry[] = [];
      for (const [index, { uuid, email }] of participantEmails.entries()) {
        const change = allChanges[index];
        if (change !== null) {
          auditEntries.push({
            eventUuid,
            action: AuditAction.ParticipantUpdated,
            actor,
            entityType: AuditEntityType.Participant,
            entityUuid: uuid,
            entityLabel: email,
            changes: [change],
            correlationId,
          });
        }
      }
      await this.auditLog.recordMany(tx, auditEntries);

      // Delete existing
      await tx.participantAttribute.deleteMany({
        where: {
          attributeUuid,
          participantUuid: { in: uniqueParticipantIds },
        },
      });

      // Insert new values
      await tx.participantAttribute.createMany({
        data: uniqueParticipantIds.map((pUuid) => ({
          participantUuid: pUuid,
          attributeUuid,
          value: valueToSave,
        })),
      });
    });

    if (fileKeysToDelete.length > 0) {
      const bucket = this.configService.getOrThrow<string>("S3_BUCKET_FORMS");
      for (const key of fileKeysToDelete) {
        await this.storageService.delete(
          bucket,
          this.storageService.extractKey(bucket, key),
        );
      }
    }

    const emittedValue =
      valueToSave == null ||
      valueToSave === Prisma.JsonNull ||
      valueToSave === Prisma.DbNull
        ? null
        : (valueToSave as Prisma.JsonValue);

    for (const participantUuid of uniqueParticipantIds) {
      this.eventEmitter.emit(
        ATTRIBUTE_CHANGED_EVENT,
        new AttributeChangedEvent(
          attributeUuid,
          participantUuid,
          eventUuid,
          emittedValue,
        ),
      );
    }
  }
  async getPublicBlockAttributes(
    eventId: string,
    blockId: string,
    requestedFields: string[],
  ) {
    if (requestedFields.length === 0) {
      return [];
    }

    const wantsEmail = requestedFields.includes("email");
    const attributeIds = requestedFields.filter((field) => field !== "email");

    if (attributeIds.length > 0) {
      const validAttributesCount = await this.prisma.attribute.count({
        where: {
          eventUuid: eventId,
          uuid: { in: attributeIds },
        },
      });

      if (validAttributesCount !== attributeIds.length) {
        throw new BadRequestException(
          "One or more requested attributes are invalid for this event.",
        );
      }
    }

    const participants = await this.prisma.participant.findMany({
      where: {
        eventUuid: eventId,
        attributes: {
          some: {
            value: {
              array_contains: blockId,
            },
          },
        },
      },
      select: {
        email: wantsEmail,
        attributes: {
          where: {
            attributeUuid: { in: attributeIds },
          },
          select: {
            attributeUuid: true,
            value: true,
          },
        },
      },
    });

    return participants.map((participant) => {
      const row: Record<string, Prisma.JsonValue> = {};

      for (const [index, field] of requestedFields.entries()) {
        if (field === "email") {
          row[index] = participant.email;
        } else {
          const attribute = participant.attributes.find(
            (a) => a.attributeUuid === field,
          );

          row[index] = attribute?.value ?? null;
        }
      }

      return row;
    });
  }
}
