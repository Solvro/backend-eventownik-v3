import {
  AuditAction,
  AuditEntityType,
} from "src/audit-log/audit-log.constants";
import { AuditLogService } from "src/audit-log/audit-log.service";
import type { AuditActor } from "src/audit-log/audit-log.types";
import { PageMetaDto } from "src/common/dto/page-meta.dto";
import { PageDto } from "src/common/dto/page.dto";
import { Prisma } from "src/generated/prisma/client";
import { ParticipantsService } from "src/participants/participants.service";
import { PrismaService } from "src/prisma/prisma.service";

import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";

import { BlockParticipantsListingDto } from "./dto/block-participants-listing.dto";
import { BlockWithParticipantCount } from "./dto/block-with-participant-count.dto";
import { CreateBlockDto } from "./dto/create-block.dto";
import { DuplicateBlockDto } from "./dto/duplicate-block.dto";
import { UpdateBlockDto } from "./dto/update-block.dto";
import { BlockParticipant } from "./entities/block-participant.entity";
import { Block } from "./entities/block.entity";

const AUDITED_BLOCK_FIELDS = [
  "name",
  "description",
  "capacity",
  "order",
  "parentUuid",
] as const;

@Injectable()
export class BlocksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly participantsService: ParticipantsService,
    private readonly auditLog: AuditLogService,
  ) {}

  private getClient(tx?: Prisma.TransactionClient) {
    return tx ?? this.prisma;
  }

  private async checkAttributeExists(
    eventId: string,
    attributeId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const prisma = this.getClient(tx);
    const attribute = await prisma.attribute.findFirst({
      where: { uuid: attributeId, eventUuid: eventId },
    });

    if (attribute === null) {
      throw new NotFoundException(
        `Attribute with UUID ${attributeId} in event ${eventId} not found`,
      );
    }

    return attribute;
  }

  private async checkParentBlockExists(
    attributeId: string,
    parentUuid: string,
    tx?: Prisma.TransactionClient,
  ) {
    const prisma = this.getClient(tx);
    const parentBlock = await prisma.block.findFirst({
      where: { uuid: parentUuid, attributeUuid: attributeId },
    });

    if (parentBlock === null) {
      throw new NotFoundException(
        `Parent block with UUID ${parentUuid} not found in attribute ${attributeId}`,
      );
    }

    return parentBlock;
  }

  async create(
    eventId: string,
    attributeId: string,
    createBlockDto: CreateBlockDto,
    actor: AuditActor,
  ) {
    await this.checkAttributeExists(eventId, attributeId);
    await this.checkParentBlockExists(attributeId, createBlockDto.parentUuid);

    return this.prisma.$transaction(async (tx) => {
      const block = await tx.block.create({
        data: {
          capacity: createBlockDto.capacity,
          order: createBlockDto.order,
          name: createBlockDto.name,
          description: createBlockDto.description,
          parentUuid: createBlockDto.parentUuid,
          attributeUuid: attributeId,
        },
      });
      await this.recordBlockAudit(tx, eventId, actor, {
        action: AuditAction.BlockCreated,
        before: null,
        after: block,
      });
      return block;
    });
  }

  private async recordBlockAudit(
    tx: Prisma.TransactionClient,
    eventId: string,
    actor: AuditActor,
    change: {
      action:
        | typeof AuditAction.BlockCreated
        | typeof AuditAction.BlockUpdated
        | typeof AuditAction.BlockDeleted;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    },
  ) {
    const changes = this.auditLog.fieldChanges(
      change.before,
      change.after,
      AUDITED_BLOCK_FIELDS,
    );
    if (changes.length === 0) {
      return;
    }

    const block = change.after ?? change.before;
    await this.auditLog.record(tx, {
      eventUuid: eventId,
      action: change.action,
      actor,
      entityType: AuditEntityType.Block,
      entityUuid: block?.uuid as string | undefined,
      entityLabel: block?.name as string | undefined,
      changes,
    });
  }

  async ensureRootBlock(
    eventId: string,
    attributeId: string,
    rootName: string,
    tx: Prisma.TransactionClient,
  ) {
    const prisma = this.getClient(tx);
    await this.checkAttributeExists(eventId, attributeId, tx);

    const existingRoot = await prisma.block.findFirst({
      where: { attributeUuid: attributeId, isRootBlock: true },
      select: { uuid: true },
    });
    if (existingRoot != null) {
      return existingRoot;
    }

    return prisma.block.create({
      data: {
        name: rootName,
        description: null,
        capacity: null,
        order: 0,
        parentUuid: null,
        attributeUuid: attributeId,
        isRootBlock: true,
      },
      select: { uuid: true },
    });
  }

  async deleteRootBlocks(attributeId: string, tx: Prisma.TransactionClient) {
    const prisma = this.getClient(tx);
    return prisma.block.deleteMany({
      where: { attributeUuid: attributeId },
    });
  }

  private async getDirectBlockParticipantCounts(
    eventId: string,
    attributeId: string,
  ): Promise<Map<string, number>> {
    const rows = await this.prisma.$queryRaw<
      { blockUuid: string; count: number }[]
    >`
      SELECT elem.block_uuid AS "blockUuid", COUNT(DISTINCT pa."participantUuid")::int AS "count"
      FROM "ParticipantsAttributes" pa
      INNER JOIN "Participants" p ON p."uuid" = pa."participantUuid"
      CROSS JOIN LATERAL (
        SELECT jsonb_array_elements_text(pa."value") AS block_uuid
        WHERE jsonb_typeof(pa."value") = 'array'
        UNION ALL
        SELECT pa."value" #>> '{}' AS block_uuid
        WHERE jsonb_typeof(pa."value") = 'string'
      ) elem
      WHERE pa."attributeUuid" = ${attributeId}::uuid
        AND p."eventUuid" = ${eventId}::uuid
      GROUP BY elem.block_uuid
    `;

    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.blockUuid, row.count);
    }
    return counts;
  }

  private async buildBlockTreeWithCounts(
    eventId: string,
    attributeId: string,
  ): Promise<BlockWithParticipantCount | null> {
    const [blocks, directCounts] = await Promise.all([
      this.prisma.block.findMany({
        where: { attributeUuid: attributeId },
      }),
      this.getDirectBlockParticipantCounts(eventId, attributeId),
    ]);

    const blocksMap = new Map<string, BlockWithParticipantCount>();

    for (const block of blocks) {
      blocksMap.set(block.uuid, {
        ...block,
        blockParticipantCount: directCounts.get(block.uuid) ?? 0,
        children: [],
      });
    }

    let rootBlock: BlockWithParticipantCount | null = null;

    for (const block of blocksMap.values()) {
      if (block.isRootBlock) {
        rootBlock = block;
      }
      if (block.parentUuid != null) {
        blocksMap.get(block.parentUuid)?.children.push(block);
      }
    }

    if (rootBlock === null) {
      return null;
    }

    this.sortBlockTree(rootBlock);

    const accumulateSubtreeCounts = (
      node: BlockWithParticipantCount,
      visited: Set<string>,
    ): number => {
      if (visited.has(node.uuid)) {
        return 0;
      }
      visited.add(node.uuid);
      let childrenTotal = 0;
      for (const child of node.children) {
        childrenTotal += accumulateSubtreeCounts(child, visited);
      }
      node.blockParticipantCount += childrenTotal;
      return node.blockParticipantCount;
    };

    accumulateSubtreeCounts(rootBlock, new Set());

    return rootBlock;
  }

  async findAll(
    eventId: string,
    attributeId: string,
  ): Promise<BlockWithParticipantCount | []> {
    await this.checkAttributeExists(eventId, attributeId);
    return (await this.buildBlockTreeWithCounts(eventId, attributeId)) ?? [];
  }

  private sortBlockTree(block: Block) {
    if (block.children == null) {
      return;
    }

    block.children.sort((a: Block, b: Block) => {
      const orderA = a.order ?? 0;
      const orderB = b.order ?? 0;
      if (orderA !== orderB) {
        return orderA - orderB;
      }
      return a.createdAt.getTime() - b.createdAt.getTime();
    });
    for (const child of block.children) {
      this.sortBlockTree(child);
    }
  }

  async findOne(eventId: string, attributeId: string, id: string) {
    const block = await this.prisma.block.findFirst({
      where: {
        uuid: id,
        attributeUuid: attributeId,
        attribute: {
          eventUuid: eventId,
        },
      },
    });

    if (block === null) {
      throw new NotFoundException(`Block with UUID ${id} not found`);
    }

    return block;
  }

  async findBlockParticipants(
    eventId: string,
    attributeId: string,
    blockId: string,
    query: BlockParticipantsListingDto,
  ): Promise<PageDto<BlockParticipant>> {
    await this.checkAttributeExists(eventId, attributeId);

    const blocks = await this.prisma.block.findMany({
      where: { attributeUuid: attributeId },
      select: { uuid: true, parentUuid: true },
    });

    if (!blocks.some((block) => block.uuid === blockId)) {
      throw new NotFoundException(`Block with UUID ${blockId} not found`);
    }

    const childrenByParent = new Map<string, string[]>();
    for (const block of blocks) {
      if (block.parentUuid === null) {
        continue;
      }
      const siblings = childrenByParent.get(block.parentUuid);
      if (siblings === undefined) {
        childrenByParent.set(block.parentUuid, [block.uuid]);
      } else {
        siblings.push(block.uuid);
      }
    }

    const subtreeBlockIds: string[] = [];
    const visited = new Set<string>();
    const stack: string[] = [blockId];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || visited.has(current)) {
        continue;
      }
      visited.add(current);
      subtreeBlockIds.push(current);
      const children = childrenByParent.get(current);
      if (children !== undefined) {
        stack.push(...children);
      }
    }

    const where: Prisma.ParticipantWhereInput = {
      eventUuid: eventId,
      attributes: {
        some: {
          attributeUuid: attributeId,
          OR: subtreeBlockIds.flatMap((uuid) => [
            { value: { array_contains: uuid } },
            { value: { equals: uuid } },
          ]),
        },
      },
    };

    const [itemCount, participants] = await this.prisma.$transaction(
      [
        this.prisma.participant.count({ where }),
        this.prisma.participant.findMany({
          where,
          skip: query.skip,
          take: query.take,
          orderBy: [{ email: "asc" }, { uuid: "asc" }],
          select: { uuid: true, email: true },
        }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    return new PageDto(
      participants,
      new PageMetaDto({ pageOptionsDto: query, itemCount }),
    );
  }

  async update(
    eventId: string,
    attributeId: string,
    id: string,
    updateBlockDto: UpdateBlockDto,
    actor: AuditActor,
  ) {
    const block = await this.findOne(eventId, attributeId, id);

    if (block.isRootBlock) {
      throw new BadRequestException("Root block cannot be modified this way");
    }

    if (updateBlockDto.parentUuid !== undefined) {
      if (updateBlockDto.parentUuid === id) {
        throw new BadRequestException("Block cannot be its own parent");
      }
      await this.checkParentBlockExists(attributeId, updateBlockDto.parentUuid);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.block.update({
        where: { uuid: id },
        data: updateBlockDto,
      });
      await this.recordBlockAudit(tx, eventId, actor, {
        action: AuditAction.BlockUpdated,
        before: block,
        after: updated,
      });
      return updated;
    });
  }

  async duplicate(
    eventId: string,
    attributeId: string,
    id: string,
    duplicateBlockDto: DuplicateBlockDto,
    actor: AuditActor,
  ) {
    const block = await this.findOne(eventId, attributeId, id);

    if (block.isRootBlock) {
      throw new BadRequestException("Root block cannot be duplicated");
    }

    return this.prisma.$transaction(async (tx) => {
      const duplicated = await tx.block.create({
        data: {
          capacity: block.capacity,
          order: block.order,
          name: duplicateBlockDto.name ?? `${block.name} - copy`,
          description: block.description,
          parentUuid: block.parentUuid,
          attributeUuid: block.attributeUuid,
        },
      });
      await this.recordBlockAudit(tx, eventId, actor, {
        action: AuditAction.BlockCreated,
        before: null,
        after: duplicated,
      });
      return duplicated;
    });
  }

  async remove(
    eventId: string,
    attributeId: string,
    id: string,
    actor: AuditActor,
  ) {
    const block = await this.findOne(eventId, attributeId, id);

    if (block.isRootBlock) {
      throw new BadRequestException(
        "Cannot delete the root block of an attribute",
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.block.delete({ where: { uuid: id } });
      await this.recordBlockAudit(tx, eventId, actor, {
        action: AuditAction.BlockDeleted,
        before: block,
        after: null,
      });
    });
  }

  async getBlockParticipantsCount(
    blockId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const prisma = this.getClient(tx);
    return prisma.participantAttribute.count({
      where: {
        value: {
          array_contains: blockId,
        },
      },
    });
  }

  /**
   * Locks the blocks until the end of the transaction. When several blocks are picked in one
   * transaction, lock them all here first: the constant order prevents deadlocks between
   * transactions that pick the same blocks in a different order.
   */
  async lockBlocks(blockIds: string[], tx: Prisma.TransactionClient) {
    if (blockIds.length === 0) {
      return;
    }
    await tx.$queryRaw`SELECT uuid FROM "Blocks" WHERE uuid IN (${Prisma.join(blockIds)}) ORDER BY uuid FOR UPDATE`;
  }

  /** Whether participants can pick the block: it belongs to the attribute and isn't the root */
  async isSelectableBlock(
    eventId: string,
    attributeId: string,
    blockId: string,
    tx: Prisma.TransactionClient,
  ) {
    const block = await tx.block.findFirst({
      where: {
        uuid: blockId,
        attributeUuid: attributeId,
        attribute: {
          eventUuid: eventId,
        },
      },
      select: { isRootBlock: true },
    });
    return block !== null && !block.isRootBlock;
  }

  /**
   * Whether any of the blocks holds more participants than its capacity allows. Lock the blocks
   * with `lockBlocks` and save the new choices first, in the same transaction.
   */
  async hasOverfilledBlock(blockIds: string[], tx: Prisma.TransactionClient) {
    const blocks = await tx.block.findMany({
      where: { uuid: { in: blockIds }, capacity: { not: null } },
      select: { uuid: true, capacity: true },
    });
    for (const { uuid, capacity } of blocks) {
      const count = await this.getBlockParticipantsCount(uuid, tx);
      if (capacity !== null && count > capacity) {
        return true;
      }
    }
    return false;
  }

  async getBlockTree(
    eventSlug: string,
    attributeUuid: string,
  ): Promise<BlockWithParticipantCount> {
    const event = await this.prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { uuid: true },
    });

    if (event === null) {
      throw new NotFoundException(`Event with slug ${eventSlug} doesn't exist`);
    }

    await this.checkAttributeExists(event.uuid, attributeUuid);

    const root = await this.buildBlockTreeWithCounts(event.uuid, attributeUuid);

    if (root === null) {
      throw new NotFoundException(
        `Attribute with UUID ${attributeUuid} doesn't have a block tree`,
      );
    }

    return root;
  }

  async getBlockParticipants(
    eventSlug: string,
    attributeUuid: string,
    blockUuid: string,
  ) {
    const event = await this.prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { uuid: true },
    });

    if (event === null) {
      throw new NotFoundException(`Event with slug ${eventSlug} doesn't exist`);
    }

    const block = await this.prisma.block.findUnique({
      where: {
        uuid: blockUuid,
        attributeUuid,
        attribute: {
          eventUuid: event.uuid,
        },
      },
      select: { uuid: true, attribute: { select: { config: true } } },
    });

    if (block?.attribute == null) {
      throw new NotFoundException(`Block with UUID ${blockUuid} doesn't exist`);
    }

    const config = block.attribute.config;
    let requestedFields: string[] = [];

    if (config !== null && typeof config === "object") {
      const configJson = config as Prisma.JsonObject;
      const participantFields = configJson.participantFields;

      if (Array.isArray(participantFields)) {
        requestedFields = participantFields.filter(
          (item): item is string =>
            typeof item === "string" && item.trim().length > 0,
        );
      }
    }

    const participants =
      await this.participantsService.getPublicBlockAttributes(
        event.uuid,
        block.uuid,
        requestedFields,
      );

    return participants;
  }
}
