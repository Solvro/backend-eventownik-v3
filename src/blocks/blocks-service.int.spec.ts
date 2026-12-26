import { AuditLogService } from "src/audit-log/audit-log.service";
import type { AuditActor } from "src/audit-log/audit-log.types";
import type { Attribute, Block, Event } from "src/generated/prisma/client";
import { LogTrigger, Prisma } from "src/generated/prisma/client";
import { AttributeType } from "src/generated/prisma/enums";
import { ParticipantsService } from "src/participants/participants.service";
import { PrismaService } from "src/prisma/prisma.service";

import { NotFoundException } from "@nestjs/common";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";

import { BlocksService } from "./blocks.service";
import type { BlockWithParticipantCount } from "./dto/block-with-participant-count.dto";

const ACTOR: AuditActor = {
  type: LogTrigger.ADMIN,
  uuid: "00000000-0000-4000-8000-0000000000aa",
  name: "Test Admin",
};

function findNodeByUuid(
  tree: BlockWithParticipantCount,
  uuid: string,
): BlockWithParticipantCount | undefined {
  if (tree.uuid === uuid) {
    return tree;
  }
  for (const child of tree.children) {
    const match = findNodeByUuid(child, uuid);
    if (match !== undefined) {
      return match;
    }
  }
  return undefined;
}

describe("BlocksService (integration)", () => {
  let service: BlocksService;
  let prisma: PrismaService;

  const createdEventUuids: string[] = [];

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BlocksService,
        AuditLogService,
        PrismaService,
        { provide: ParticipantsService, useValue: {} },
      ],
    }).compile();

    service = module.get<BlocksService>(BlocksService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  afterAll(async () => {
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await prisma.$disconnect();
  });

  async function createBlockAttribute(maxSelections = 1): Promise<{
    event: Event;
    attribute: Attribute;
    root: Block;
  }> {
    const event = await prisma.event.create({
      data: {
        name: "Test Event",
        slug: `blocks-service-int-${String(Date.now())}-${Math.random().toString(36).slice(2)}`,
        startDate: new Date("2025-06-01"),
        endDate: new Date("2025-06-02"),
      },
    });
    createdEventUuids.push(event.uuid);
    const attribute = await prisma.attribute.create({
      data: {
        eventUuid: event.uuid,
        type: AttributeType.block,
        name: "Rooms",
        order: 1,
        config: { maxSelections },
      },
    });
    const root = await prisma.block.create({
      data: {
        name: "Root",
        attributeUuid: attribute.uuid,
        isRootBlock: true,
        order: 0,
      },
    });
    return { event, attribute, root };
  }

  async function createBlock(
    attribute: Attribute,
    parent: Block,
    capacity: number | null,
    order: number | null = null,
  ): Promise<Block> {
    return prisma.block.create({
      data: {
        name: "Room",
        attributeUuid: attribute.uuid,
        parentUuid: parent.uuid,
        capacity,
        order,
      },
    });
  }

  async function signUpParticipant(
    event: Event,
    attribute: Attribute,
    block: Block,
  ) {
    await signUpParticipantWithValue(event, attribute, [block.uuid]);
  }

  async function signUpParticipantWithValue(
    event: Event,
    attribute: Attribute,
    value: string[] | Prisma.InputJsonValue | typeof Prisma.JsonNull,
  ) {
    await prisma.participant.create({
      data: {
        email: `${Math.random().toString(36).slice(2)}@blocks-capacity.local`,
        eventUuid: event.uuid,
        attributes: {
          create: { attributeUuid: attribute.uuid, value },
        },
      },
    });
  }

  async function createUnorderedChildren() {
    const setup = await createBlockAttribute();
    const second = await createBlock(setup.attribute, setup.root, null, 2);
    const unordered = await createBlock(setup.attribute, setup.root, null);
    const first = await createBlock(setup.attribute, setup.root, null, 1);
    return { ...setup, expected: [unordered, first, second] };
  }

  describe("isSelectableBlock", () => {
    it("accepts a block of the attribute, also when it is full", async () => {
      const { event, attribute, root } = await createBlockAttribute();
      const block = await createBlock(attribute, root, 1);
      await signUpParticipant(event, attribute, block);

      expect(
        await service.isSelectableBlock(
          event.uuid,
          attribute.uuid,
          block.uuid,
          prisma,
        ),
      ).toBe(true);
    });

    it("rejects the root block and blocks of another event", async () => {
      const { event, attribute, root } = await createBlockAttribute();
      const other = await createBlockAttribute();
      const otherBlock = await createBlock(other.attribute, other.root, null);

      for (const blockUuid of [root.uuid, otherBlock.uuid]) {
        expect(
          await service.isSelectableBlock(
            event.uuid,
            attribute.uuid,
            blockUuid,
            prisma,
          ),
        ).toBe(false);
      }
    });
  });

  describe("hasOverfilledBlock", () => {
    it.each([
      { capacity: null, participants: 2, expected: false },
      { capacity: 2, participants: 1, expected: false },
      { capacity: 2, participants: 2, expected: false },
      { capacity: 1, participants: 2, expected: true },
    ])(
      "returns $expected for $participants participants and capacity $capacity",
      async ({ capacity, participants, expected }) => {
        const { event, attribute, root } = await createBlockAttribute();
        const empty = await createBlock(attribute, root, 1);
        const block = await createBlock(attribute, root, capacity);
        for (let index = 0; index < participants; index++) {
          await signUpParticipant(event, attribute, block);
        }

        expect(
          await service.hasOverfilledBlock([empty.uuid, block.uuid], prisma),
        ).toBe(expected);
      },
    );
  });

  describe("getBlockTree", () => {
    it("reports the participant count for blocks without a capacity", async () => {
      const { event, attribute, root } = await createBlockAttribute();
      const block = await createBlock(attribute, root, null);
      await signUpParticipant(event, attribute, block);

      const tree = await service.getBlockTree(event.slug, attribute.uuid);

      const child = (
        tree as { children: { uuid: string; blockParticipantCount?: number }[] }
      ).children.find((candidate) => candidate.uuid === block.uuid);
      expect(child?.blockParticipantCount).toBe(1);
    });
  });

  describe("block tree participant counts (findAll & getBlockTree)", () => {
    it("reports counts for empty, occupied, full, and unlimited blocks and root total in findAll and getBlockTree", async () => {
      const { event, attribute, root } = await createBlockAttribute();
      const empty = await createBlock(attribute, root, 5, 1);
      const occupied = await createBlock(attribute, root, 5, 2);
      const full = await createBlock(attribute, root, 1, 3);
      const unlimitedEmpty = await createBlock(attribute, root, null, 4);
      const unlimitedOccupied = await createBlock(attribute, root, null, 5);

      await signUpParticipant(event, attribute, occupied);
      await signUpParticipant(event, attribute, occupied);
      await signUpParticipant(event, attribute, full);
      await signUpParticipant(event, attribute, unlimitedOccupied);
      await signUpParticipant(event, attribute, unlimitedOccupied);
      await signUpParticipant(event, attribute, unlimitedOccupied);

      const adminTree = (await service.findAll(
        event.uuid,
        attribute.uuid,
      )) as BlockWithParticipantCount;
      const publicTree = await service.getBlockTree(event.slug, attribute.uuid);

      for (const tree of [adminTree, publicTree]) {
        expect(tree.blockParticipantCount).toBe(6);
        expect(tree.capacity).toBeNull();
        expect(findNodeByUuid(tree, empty.uuid)).toMatchObject({
          blockParticipantCount: 0,
          capacity: 5,
        });
        expect(findNodeByUuid(tree, occupied.uuid)).toMatchObject({
          blockParticipantCount: 2,
          capacity: 5,
        });
        expect(findNodeByUuid(tree, full.uuid)).toMatchObject({
          blockParticipantCount: 1,
          capacity: 1,
        });
        expect(findNodeByUuid(tree, unlimitedEmpty.uuid)).toMatchObject({
          blockParticipantCount: 0,
          capacity: null,
        });
        expect(findNodeByUuid(tree, unlimitedOccupied.uuid)).toMatchObject({
          blockParticipantCount: 3,
          capacity: null,
        });
      }
    });

    it("aggregates counts bottom-up across multi-level trees without altering stored capacity", async () => {
      const { event, attribute, root } = await createBlockAttribute();
      const building = await createBlock(attribute, root, 10, 1);
      const floor = await createBlock(attribute, building, null, 1);
      const roomA = await createBlock(attribute, floor, 4, 1);
      const roomB = await createBlock(attribute, floor, 4, 2);

      await signUpParticipant(event, attribute, roomA);
      await signUpParticipant(event, attribute, roomA);
      await signUpParticipant(event, attribute, roomB);
      await signUpParticipant(event, attribute, floor);

      const adminTree = (await service.findAll(
        event.uuid,
        attribute.uuid,
      )) as BlockWithParticipantCount;
      const publicTree = await service.getBlockTree(event.slug, attribute.uuid);

      for (const tree of [adminTree, publicTree]) {
        expect(findNodeByUuid(tree, roomA.uuid)).toMatchObject({
          blockParticipantCount: 2,
          capacity: 4,
        });
        expect(findNodeByUuid(tree, roomB.uuid)).toMatchObject({
          blockParticipantCount: 1,
          capacity: 4,
        });
        expect(findNodeByUuid(tree, floor.uuid)).toMatchObject({
          blockParticipantCount: 4,
          capacity: null,
        });
        expect(findNodeByUuid(tree, building.uuid)).toMatchObject({
          blockParticipantCount: 4,
          capacity: 10,
        });
        expect(tree.blockParticipantCount).toBe(4);
        expect(tree.capacity).toBeNull();
      }
    });

    it("counts occupied seats across multiple selections (maxSelections > 1) and deduplicates repeated UUID in one array", async () => {
      const { event, attribute, root } = await createBlockAttribute(2);
      const parent = await createBlock(attribute, root, null, 1);
      const roomA = await createBlock(attribute, parent, 5, 1);
      const roomB = await createBlock(attribute, parent, 5, 2);

      await signUpParticipantWithValue(event, attribute, [
        roomA.uuid,
        roomB.uuid,
      ]);
      await signUpParticipantWithValue(event, attribute, [
        roomA.uuid,
        roomA.uuid,
      ]);

      const adminTree = (await service.findAll(
        event.uuid,
        attribute.uuid,
      )) as BlockWithParticipantCount;
      const publicTree = await service.getBlockTree(event.slug, attribute.uuid);

      for (const tree of [adminTree, publicTree]) {
        expect(findNodeByUuid(tree, roomA.uuid)?.blockParticipantCount).toBe(2);
        expect(findNodeByUuid(tree, roomB.uuid)?.blockParticipantCount).toBe(1);
        expect(findNodeByUuid(tree, parent.uuid)?.blockParticipantCount).toBe(
          3,
        );
        expect(tree.blockParticipantCount).toBe(3);
      }
    });

    it("handles legacy scalar string values, malformed JSONB values, stale UUIDs, and isolates other events/attributes", async () => {
      const { event, attribute, root } = await createBlockAttribute();
      const roomA = await createBlock(attribute, root, 5, 1);

      await signUpParticipantWithValue(event, attribute, roomA.uuid);
      await signUpParticipantWithValue(event, attribute, Prisma.JsonNull);
      await signUpParticipantWithValue(event, attribute, []);
      await signUpParticipantWithValue(event, attribute, 123);
      await signUpParticipantWithValue(event, attribute, { invalid: true });
      await signUpParticipantWithValue(event, attribute, [
        "00000000-0000-4000-8000-000000000099",
      ]);

      const otherAttribute = await prisma.attribute.create({
        data: {
          eventUuid: event.uuid,
          type: AttributeType.block,
          name: "Other Rooms",
          order: 2,
          config: { maxSelections: 1 },
        },
      });
      await signUpParticipant(event, otherAttribute, roomA);

      const other = await createBlockAttribute();
      const otherRoom = await createBlock(other.attribute, other.root, 5, 1);
      await signUpParticipant(other.event, other.attribute, otherRoom);
      await signUpParticipant(other.event, other.attribute, roomA);

      const adminTree = (await service.findAll(
        event.uuid,
        attribute.uuid,
      )) as BlockWithParticipantCount;
      const publicTree = await service.getBlockTree(event.slug, attribute.uuid);

      for (const tree of [adminTree, publicTree]) {
        expect(findNodeByUuid(tree, roomA.uuid)?.blockParticipantCount).toBe(1);
        expect(tree.blockParticipantCount).toBe(1);
      }
    });

    it("returns [] from findAll when attribute has no root block, and throws NotFoundException from getBlockTree on unknown eventSlug", async () => {
      const { event, attribute } = await createBlockAttribute();
      const attributeWithoutRoot = await prisma.attribute.create({
        data: {
          eventUuid: event.uuid,
          type: AttributeType.block,
          name: "No Root",
          order: 2,
          config: { maxSelections: 1 },
        },
      });
      const other = await createBlockAttribute();

      expect(
        await service.findAll(event.uuid, attributeWithoutRoot.uuid),
      ).toEqual([]);
      await expect(
        service.getBlockTree("non-existent-slug", attribute.uuid),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.getBlockTree(event.slug, other.attribute.uuid),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("child ordering", () => {
    it("sorts the public tree by order, treating a missing order as 0", async () => {
      const { event, attribute, expected } = await createUnorderedChildren();

      const tree = (await service.getBlockTree(event.slug, attribute.uuid)) as {
        children: { uuid: string }[];
      };

      expect(tree.children.map((child) => child.uuid)).toEqual(
        expected.map((block) => block.uuid),
      );
    });

    it("sorts the admin tree the same way", async () => {
      const { event, attribute, expected } = await createUnorderedChildren();

      const tree = (await service.findAll(event.uuid, attribute.uuid)) as {
        children: { uuid: string }[];
      };

      expect(tree.children.map((child) => child.uuid)).toEqual(
        expected.map((block) => block.uuid),
      );
    });
  });

  describe("BlocksService - Concurrency / Race Condition", () => {
    it("should allow only one sign-up when capacity is set to 1 and reject the concurrent request", async () => {
      const { event, attribute, root } = await createBlockAttribute();
      const block = await createBlock(attribute, root, 1);

      const signUp = async (email: string) =>
        prisma.$transaction(async (tx) => {
          await service.lockBlocks([block.uuid], tx);
          await tx.participant.create({
            data: {
              email,
              eventUuid: event.uuid,
              attributes: {
                create: { attributeUuid: attribute.uuid, value: [block.uuid] },
              },
            },
          });
          if (await service.hasOverfilledBlock([block.uuid], tx)) {
            throw new Error("at full capacity");
          }
        });
      const results = await Promise.allSettled([
        signUp("user1@test.local"),
        signUp("user2@test.local"),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => {
        if (r.status === "rejected") {
          return (r.reason as Error).message.includes("at full capacity");
        }
        return false;
      });

      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);
    });
  });
  describe("audit log", () => {
    it("records create, update, duplicate and remove", async () => {
      const { event, attribute, root } = await createBlockAttribute();

      const block = await service.create(
        event.uuid,
        attribute.uuid,
        { name: "Room A", capacity: 10, parentUuid: root.uuid },
        ACTOR,
      );
      await service.update(
        event.uuid,
        attribute.uuid,
        block.uuid,
        { capacity: 20 },
        ACTOR,
      );
      const copy = await service.duplicate(
        event.uuid,
        attribute.uuid,
        block.uuid,
        {},
        ACTOR,
      );
      await service.remove(event.uuid, attribute.uuid, copy.uuid, ACTOR);

      const entries = await prisma.auditLog.findMany({
        where: { eventUuid: event.uuid },
        orderBy: { createdAt: "asc" },
      });

      expect(entries.map((entry) => entry.action)).toEqual([
        "block.created",
        "block.updated",
        "block.created",
        "block.deleted",
      ]);
      expect(entries[1]).toMatchObject({
        entityUuid: block.uuid,
        entityLabel: "Room A",
      });
      expect(entries[1].changes).toMatchObject([
        { field: "capacity", from: 10, to: 20 },
      ]);
      expect(entries[3].entityLabel).toBe("Room A - copy");
    });
  });
});
