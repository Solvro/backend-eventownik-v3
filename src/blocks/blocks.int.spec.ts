import { AuditLogService } from "src/audit-log/audit-log.service";
import type { AuditActor } from "src/audit-log/audit-log.types";
import { LogTrigger } from "src/generated/prisma/client";
import { ParticipantsService } from "src/participants/participants.service";
import { PrismaService } from "src/prisma/prisma.service";

import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";

import { BlocksPublicController } from "./block-public.controller";
import { BlocksController } from "./blocks.controller";
import { BlocksService } from "./blocks.service";
import type { BlockWithParticipantCount } from "./dto/block-with-participant-count.dto";
import type { CreateBlockDto } from "./dto/create-block.dto";
import type { UpdateBlockDto } from "./dto/update-block.dto";

const ACTOR: AuditActor = {
  type: LogTrigger.ADMIN,
  uuid: "00000000-0000-4000-8000-0000000000aa",
  name: "Test Admin",
};

describe("Blocks Integration", () => {
  let blocksController: BlocksController;
  let blocksPublicController: BlocksPublicController;
  let blocksService: BlocksService;

  const mockPrismaService = {
    block: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    participantAttribute: {
      count: jest.fn(),
    },
    attribute: {
      findFirst: jest.fn(),
    },
    event: {
      findUnique: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };

  const mockAuditLogService = {
    record: jest.fn(),
    fieldChanges: () => [],
  };

  const mockParticipantService = {
    findAll: jest.fn(),
    getPublicBlockAttributes: jest.fn(),
  };

  const eventId = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
  const attributeId = "3fa85f64-5717-4562-b3fc-2c963f66afa7";
  const blockId = "3fa85f64-5717-4562-b3fc-2c963f66afa8";

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [BlocksController, BlocksPublicController],
      providers: [
        BlocksService,
        {
          provide: ParticipantsService,
          useValue: mockParticipantService,
        },
        { provide: AuditLogService, useValue: mockAuditLogService },
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
      ],
    }).compile();

    blocksController = module.get<BlocksController>(BlocksController);
    blocksService = module.get<BlocksService>(BlocksService);
    blocksPublicController = module.get<BlocksPublicController>(
      BlocksPublicController,
    );

    jest.clearAllMocks();
    mockPrismaService.$queryRaw.mockResolvedValue([]);
    mockPrismaService.$transaction.mockImplementation(
      (callback: (tx: typeof mockPrismaService) => unknown) =>
        callback(mockPrismaService),
    );
  });

  describe("create", () => {
    it("should create a block successfully", async () => {
      const dto: CreateBlockDto = {
        name: "Test Block",
        capacity: 100,
        parentUuid: "some-parent-uuid",
      };

      mockPrismaService.attribute.findFirst.mockResolvedValue({
        uuid: attributeId,
        eventUuid: eventId,
      });
      mockPrismaService.block.create.mockResolvedValue({
        uuid: blockId,
        name: dto.name,
        capacity: dto.capacity,
        attributeUuid: attributeId,
      });

      const result = await blocksController.create(
        eventId,
        attributeId,
        dto,
        ACTOR,
      );

      expect(mockPrismaService.attribute.findFirst).toHaveBeenCalledWith({
        where: { uuid: attributeId, eventUuid: eventId },
      });
      expect(mockPrismaService.block.create).toHaveBeenCalledWith({
        data: {
          capacity: dto.capacity,
          order: dto.order,
          name: dto.name,
          description: dto.description,
          parentUuid: dto.parentUuid,
          attributeUuid: attributeId,
        },
      });
      expect(result).toHaveProperty("uuid", blockId);
      expect(result).toHaveProperty("name", dto.name);
    });

    it("should throw NotFoundException if attribute or event not found", async () => {
      mockPrismaService.attribute.findFirst.mockResolvedValue(null);
      const dto: CreateBlockDto = {
        name: "Test Block",
        parentUuid: "fake-parent-uuid",
      };

      await expect(
        blocksController.create(eventId, attributeId, dto, ACTOR),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("findAll", () => {
    it("should return a nested tree structure of blocks", async () => {
      mockPrismaService.attribute.findFirst.mockResolvedValue({
        uuid: attributeId,
        eventUuid: eventId,
      });

      const mockBlocks = [
        {
          uuid: "root-uuid",
          name: "Root Block",
          isRootBlock: true,
          parentUuid: null,
          order: 0,
          createdAt: new Date("2024-01-01"),
        },
        {
          uuid: "child-uuid",
          name: "Child Block",
          isRootBlock: false,
          parentUuid: "root-uuid",
          order: 1,
          createdAt: new Date("2024-01-02"),
        },
      ];

      mockPrismaService.block.findMany.mockResolvedValue(mockBlocks);
      mockPrismaService.$queryRaw.mockResolvedValue([
        { blockUuid: "child-uuid", count: 2 },
      ]);

      const result = (await blocksController.findAll(
        eventId,
        attributeId,
      )) as BlockWithParticipantCount;

      expect(mockPrismaService.block.findMany).toHaveBeenCalledWith({
        where: { attributeUuid: attributeId },
      });

      expect(result).toHaveProperty("uuid", "root-uuid");
      expect(result.blockParticipantCount).toBe(2);

      expect(result.children).toHaveLength(1);
      expect(result.children[0]).toMatchObject({
        uuid: "child-uuid",
        blockParticipantCount: 2,
      });
    });
  });

  describe("findOne", () => {
    it("should return a block if found", async () => {
      mockPrismaService.block.findFirst.mockResolvedValue({
        uuid: blockId,
        name: "Test Block",
      });

      const result = await blocksController.findOne(
        eventId,
        attributeId,
        blockId,
      );

      expect(result).toHaveProperty("uuid", blockId);
    });

    it("should throw NotFoundException if block not found", async () => {
      mockPrismaService.block.findFirst.mockResolvedValue(null);

      await expect(
        blocksController.findOne(eventId, attributeId, blockId),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("update", () => {
    it("should update a block successfully", async () => {
      const dto: UpdateBlockDto = {
        name: "Updated Block",
        parentUuid: "some-parent-uuid",
      };
      mockPrismaService.block.findFirst.mockResolvedValue({
        uuid: blockId,
        isRootBlock: false,
      });
      mockPrismaService.block.update.mockResolvedValue(
        Object.assign({ uuid: blockId }, dto),
      );

      const result = await blocksController.update(
        eventId,
        attributeId,
        blockId,
        dto,
        ACTOR,
      );

      expect(result).toHaveProperty("uuid", blockId);
      expect(result).toHaveProperty("name", "Updated Block");
    });

    it("should update a block without a parentUuid and leave its parent alone", async () => {
      const dto: UpdateBlockDto = { name: "Renamed Block" };
      mockPrismaService.block.findFirst.mockResolvedValue({
        uuid: blockId,
        isRootBlock: false,
      });
      mockPrismaService.block.update.mockResolvedValue({
        uuid: blockId,
        name: dto.name,
      });

      await blocksController.update(eventId, attributeId, blockId, dto, ACTOR);

      expect(mockPrismaService.block.update).toHaveBeenCalledWith({
        where: { uuid: blockId },
        data: { name: "Renamed Block" },
      });
    });

    it("should reject making a block its own parent", async () => {
      mockPrismaService.block.findFirst.mockResolvedValue({
        uuid: blockId,
        isRootBlock: false,
      });

      await expect(
        blocksController.update(
          eventId,
          attributeId,
          blockId,
          {
            parentUuid: blockId,
          },
          ACTOR,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("duplicate", () => {
    it("should duplicate a non-root block with a default name and no children", async () => {
      mockPrismaService.block.findFirst.mockResolvedValue({
        uuid: blockId,
        name: "Room 101",
        description: "First floor room",
        capacity: 30,
        order: 2,
        parentUuid: "parent-uuid",
        attributeUuid: attributeId,
        isRootBlock: false,
      });
      mockPrismaService.block.create.mockResolvedValue({
        uuid: "new-block-uuid",
        name: "Room 101 - copy",
      });

      const result = await blocksController.duplicate(
        eventId,
        attributeId,
        blockId,
        {},
        ACTOR,
      );

      expect(mockPrismaService.block.create).toHaveBeenCalledWith({
        data: {
          capacity: 30,
          order: 2,
          name: "Room 101 - copy",
          description: "First floor room",
          parentUuid: "parent-uuid",
          attributeUuid: attributeId,
        },
      });
      expect(result).toHaveProperty("uuid", "new-block-uuid");
    });

    it("should use the provided name when duplicating", async () => {
      mockPrismaService.block.findFirst.mockResolvedValue({
        uuid: blockId,
        name: "Room 101",
        description: null,
        capacity: 30,
        order: 2,
        parentUuid: "parent-uuid",
        attributeUuid: attributeId,
        isRootBlock: false,
      });
      mockPrismaService.block.create.mockResolvedValue({ uuid: "new-uuid" });

      await blocksController.duplicate(
        eventId,
        attributeId,
        blockId,
        {
          name: "Custom block",
        },
        ACTOR,
      );

      expect(mockPrismaService.block.create).toHaveBeenCalledWith({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        data: expect.objectContaining({ name: "Custom block" }),
      });
    });

    it("should throw BadRequestException when duplicating a root block", async () => {
      mockPrismaService.block.findFirst.mockResolvedValue({
        uuid: blockId,
        name: "Root",
        isRootBlock: true,
      });

      await expect(
        blocksController.duplicate(eventId, attributeId, blockId, {}, ACTOR),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.block.create).not.toHaveBeenCalled();
    });

    it("should throw NotFoundException when the block is not in the event/attribute (IDOR)", async () => {
      mockPrismaService.block.findFirst.mockResolvedValue(null);

      await expect(
        blocksController.duplicate(eventId, attributeId, blockId, {}, ACTOR),
      ).rejects.toThrow(NotFoundException);
      expect(mockPrismaService.block.create).not.toHaveBeenCalled();
    });
  });

  describe("remove", () => {
    it("should remove a block successfully", async () => {
      mockPrismaService.block.findFirst.mockResolvedValue({
        uuid: blockId,
        isRootBlock: false,
      });
      mockPrismaService.block.delete.mockResolvedValue({ uuid: blockId });

      await blocksController.remove(eventId, attributeId, blockId, ACTOR);

      expect(mockPrismaService.block.delete).toHaveBeenCalledWith({
        where: { uuid: blockId },
      });
    });
  });

  describe("getBlockTree", () => {
    const eventSlug = "sample-event";
    const eventUuid = "event-uuid";

    const rootBlock = {
      uuid: "root-block",
      name: "Root",
      parentUuid: null,
      attributeUuid: "attr-uuid",
      isRootBlock: true,
      capacity: null,
      order: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const childBlock = {
      uuid: "child-block",
      name: "Child",
      parentUuid: "root-block",
      attributeUuid: "attr-uuid",
      isRootBlock: false,
      capacity: 10,
      order: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const nestedBlock = {
      uuid: "nested-block",
      name: "Nested",
      parentUuid: "child-block",
      attributeUuid: "attr-uuid",
      isRootBlock: false,
      capacity: 5,
      order: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    it("should return block tree with participant counts", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue({
        uuid: eventUuid,
      });
      mockPrismaService.attribute.findFirst.mockResolvedValue({
        uuid: "attr-uuid",
        eventUuid,
      });

      mockPrismaService.block.findMany.mockResolvedValue([
        rootBlock,
        childBlock,
        nestedBlock,
      ]);
      mockPrismaService.$queryRaw.mockResolvedValue([
        { blockUuid: "child-block", count: 3 },
        { blockUuid: "nested-block", count: 1 },
      ]);

      const result = await blocksPublicController.getBlockTree(
        eventSlug,
        "attr-uuid",
      );

      expect(mockPrismaService.event.findUnique).toHaveBeenCalledWith({
        where: { slug: eventSlug },
        select: { uuid: true },
      });

      expect(mockPrismaService.attribute.findFirst).toHaveBeenCalledWith({
        where: { uuid: "attr-uuid", eventUuid },
      });

      expect(mockPrismaService.block.findMany).toHaveBeenCalledWith({
        where: {
          attributeUuid: "attr-uuid",
        },
      });

      expect(result).toMatchObject({
        uuid: "root-block",
        blockParticipantCount: 4,
        children: [
          {
            uuid: "child-block",
            blockParticipantCount: 4,
            children: [
              {
                uuid: "nested-block",
                blockParticipantCount: 1,
                children: [],
              },
            ],
          },
        ],
      });
    });

    it("should throw when root block does not exist", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue({
        uuid: eventUuid,
      });
      mockPrismaService.attribute.findFirst.mockResolvedValue({
        uuid: "attr-uuid",
        eventUuid,
      });

      mockPrismaService.block.findMany.mockResolvedValue([
        {
          ...childBlock,
          isRootBlock: false,
        },
      ]);

      await expect(
        blocksPublicController.getBlockTree(eventSlug, "attr-uuid"),
      ).rejects.toThrow(NotFoundException);
    });

    it("should return root block with empty children array", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue({
        uuid: eventUuid,
      });
      mockPrismaService.attribute.findFirst.mockResolvedValue({
        uuid: "attr-uuid",
        eventUuid,
      });

      mockPrismaService.block.findMany.mockResolvedValue([rootBlock]);

      const result = await blocksPublicController.getBlockTree(
        eventSlug,
        "attr-uuid",
      );

      expect(result).toMatchObject({
        uuid: "root-block",
        blockParticipantCount: 0,
        children: [],
      });
    });

    it("should throw NotFoundException when event does not exist", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue(null);

      await expect(
        blocksService.getBlockTree(eventSlug, "attr-uuid"),
      ).rejects.toThrow(NotFoundException);

      expect(mockPrismaService.attribute.findFirst).not.toHaveBeenCalled();
      expect(mockPrismaService.block.findMany).not.toHaveBeenCalled();
    });

    it("should calculate participant count for unlimited non-root blocks", async () => {
      const unlimitedChild = {
        ...childBlock,
        capacity: null,
      };
      mockPrismaService.event.findUnique.mockResolvedValue({
        uuid: eventUuid,
      });
      mockPrismaService.attribute.findFirst.mockResolvedValue({
        uuid: "attr-uuid",
        eventUuid,
      });
      mockPrismaService.block.findMany.mockResolvedValue([
        rootBlock,
        unlimitedChild,
      ]);
      mockPrismaService.$queryRaw.mockResolvedValue([
        { blockUuid: "child-block", count: 2 },
      ]);

      const result = await blocksService.getBlockTree(eventSlug, "attr-uuid");

      expect(result).toMatchObject({
        uuid: "root-block",
        blockParticipantCount: 2,
        children: [
          {
            uuid: "child-block",
            capacity: null,
            blockParticipantCount: 2,
            children: [],
          },
        ],
      });
    });
  });

  describe("getBlockParticipants", () => {
    it("throws if event does not exist", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue(null);

      await expect(
        blocksPublicController.getBlockParticipants(
          "event-slug",
          "attr-uuid",
          "block-uuid",
        ),
      ).rejects.toThrow(NotFoundException);

      expect(mockPrismaService.block.findUnique).not.toHaveBeenCalled();
    });

    it("throws if block does not exist", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue({
        uuid: "event-uuid",
      });
      mockPrismaService.block.findUnique.mockResolvedValue(null);

      await expect(
        blocksPublicController.getBlockParticipants(
          "event-slug",
          "attr-uuid",
          "block-uuid",
        ),
      ).rejects.toThrow(NotFoundException);

      expect(mockParticipantService.findAll).not.toHaveBeenCalled();
    });

    it("throws if block attribute is missing", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue({
        uuid: "event-uuid",
      });

      mockPrismaService.block.findUnique.mockResolvedValue({
        uuid: "block-uuid",
        attribute: null,
      });

      await expect(
        blocksPublicController.getBlockParticipants(
          "event-slug",
          "attr-uuid",
          "block-uuid",
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it("returns participants without bonus attributes", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue({
        uuid: "event-uuid",
      });

      mockPrismaService.block.findUnique.mockResolvedValue({
        uuid: "block-uuid",
        attribute: { config: null },
      });

      mockParticipantService.getPublicBlockAttributes.mockResolvedValue([
        "p1",
        "p2",
      ]);

      const result = await blocksPublicController.getBlockParticipants(
        "event-slug",
        "attr-uuid",
        "block-uuid",
      );

      expect(
        mockParticipantService.getPublicBlockAttributes,
      ).toHaveBeenCalledWith("event-uuid", "block-uuid", []);

      expect(result).toEqual(["p1", "p2"]);
    });

    it("extracts participantFields from config", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue({
        uuid: "event-uuid",
      });

      mockPrismaService.block.findUnique.mockResolvedValue({
        uuid: "block-uuid",
        attribute: {
          config: {
            participantFields: ["a", "b", "c"],
          },
        },
      });

      mockParticipantService.getPublicBlockAttributes.mockResolvedValue(["p1"]);

      await blocksPublicController.getBlockParticipants(
        "event-slug",
        "attr-uuid",
        "block-uuid",
      );

      expect(
        mockParticipantService.getPublicBlockAttributes,
      ).toHaveBeenCalledWith("event-uuid", "block-uuid", ["a", "b", "c"]);
    });

    it("ignores invalid participantFields", async () => {
      mockPrismaService.event.findUnique.mockResolvedValue({
        uuid: "event-uuid",
      });

      mockPrismaService.block.findUnique.mockResolvedValue({
        uuid: "block-uuid",
        attribute: {
          config: {
            participantFields: ["a", 123, null, "b", {}],
          },
        },
      });

      mockParticipantService.getPublicBlockAttributes.mockResolvedValue(["p1"]);

      await blocksPublicController.getBlockParticipants(
        "event-slug",
        "attr-uuid",
        "block-uuid",
      );

      expect(
        mockParticipantService.getPublicBlockAttributes,
      ).toHaveBeenCalledWith("event-uuid", "block-uuid", ["a", "b"]);
    });
  });
});
