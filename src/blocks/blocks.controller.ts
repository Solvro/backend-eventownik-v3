import type { AuditActor } from "src/audit-log/audit-log.types";
import { CurrentAuditActor } from "src/audit-log/current-audit-actor.decorator";
import { JwtAuthGuard } from "src/auth/jwt-auth.guard";
import { RequirePermission } from "src/auth/permissions.decorator";
import { PermissionsGuard } from "src/auth/permissions.guard";
import { ApiPaginatedResponse } from "src/common/decorators/api-paginated-response.decorator";
import { PageDto } from "src/common/dto/page.dto";
import { PermissionType } from "src/generated/prisma/enums";

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { BlocksService } from "./blocks.service";
import { BlockParticipantsListingDto } from "./dto/block-participants-listing.dto";
import { BlockWithParticipantCount } from "./dto/block-with-participant-count.dto";
import { CreateBlockDto } from "./dto/create-block.dto";
import { DuplicateBlockDto } from "./dto/duplicate-block.dto";
import { UpdateBlockDto } from "./dto/update-block.dto";
import { BlockParticipant } from "./entities/block-participant.entity";
import { Block } from "./entities/block.entity";

@ApiTags("Blocks")
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission(PermissionType.MANAGE_EVENT)
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "Unauthorized" })
@ApiForbiddenResponse({ description: "Forbidden - insufficient permissions" })
@Controller("events/:eventId/attributes/:attributeId/blocks")
export class BlocksController {
  constructor(private readonly blocksService: BlocksService) {}

  @Post()
  @ApiOperation({ summary: "Create a block" })
  @ApiParam({ name: "eventId", description: "UUID of the event" })
  @ApiParam({ name: "attributeId", description: "UUID of the attribute" })
  @ApiCreatedResponse({ description: "The created block", type: Block })
  async create(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Param("attributeId", ParseUUIDPipe) attributeId: string,
    @Body() createBlockDto: CreateBlockDto,
    @CurrentAuditActor() actor: AuditActor,
  ) {
    return this.blocksService.create(
      eventId,
      attributeId,
      createBlockDto,
      actor,
    );
  }

  @Get()
  @RequirePermission([
    PermissionType.MANAGE_EVENT,
    PermissionType.MANAGE_PARTICIPANT,
  ])
  @ApiOperation({ summary: "Get all blocks for the attribute" })
  @ApiParam({ name: "eventId", description: "UUID of the event" })
  @ApiParam({ name: "attributeId", description: "UUID of the attribute" })
  @ApiOkResponse({
    description:
      "Tree of blocks starting from the root with participant counts",
    type: BlockWithParticipantCount,
  })
  @ApiNotFoundResponse({ description: "Attribute not found" })
  async findAll(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Param("attributeId", ParseUUIDPipe) attributeId: string,
  ): Promise<BlockWithParticipantCount | []> {
    return this.blocksService.findAll(eventId, attributeId);
  }

  @Get(":blockId/participants")
  @RequirePermission(PermissionType.MANAGE_PARTICIPANT)
  @ApiOperation({
    summary: "Get paginated participants assigned to a block or its sub-blocks",
    description:
      "Returns unique participants assigned to the block or any of its descendants. Requires MANAGE_PARTICIPANT permission.",
  })
  @ApiParam({ name: "eventId", description: "UUID of the event" })
  @ApiParam({ name: "attributeId", description: "UUID of the attribute" })
  @ApiParam({ name: "blockId", description: "UUID of the block" })
  @ApiPaginatedResponse(BlockParticipant)
  @ApiBadRequestResponse({
    description: "Invalid UUID or pagination parameters",
  })
  @ApiNotFoundResponse({ description: "Attribute or block not found" })
  async findParticipants(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Param("attributeId", ParseUUIDPipe) attributeId: string,
    @Param("blockId", ParseUUIDPipe) blockId: string,
    @Query() query: BlockParticipantsListingDto,
  ): Promise<PageDto<BlockParticipant>> {
    return this.blocksService.findBlockParticipants(
      eventId,
      attributeId,
      blockId,
      query,
    );
  }

  @Get(":id")
  @RequirePermission([
    PermissionType.MANAGE_EVENT,
    PermissionType.MANAGE_PARTICIPANT,
  ])
  @ApiOperation({ summary: "Get block by ID" })
  @ApiParam({ name: "eventId", description: "UUID of the event" })
  @ApiParam({ name: "attributeId", description: "UUID of the attribute" })
  @ApiParam({ name: "id", description: "UUID of the block" })
  @ApiOkResponse({ description: "The block", type: Block })
  @ApiNotFoundResponse({ description: "Block not found" })
  async findOne(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Param("attributeId", ParseUUIDPipe) attributeId: string,
    @Param("id", ParseUUIDPipe) blockId: string,
  ) {
    return this.blocksService.findOne(eventId, attributeId, blockId);
  }

  @Post(":id/duplicate")
  @ApiOperation({
    summary: "Duplicate a block (basic attributes only, without children)",
  })
  @ApiParam({ name: "eventId", description: "UUID of the event" })
  @ApiParam({ name: "attributeId", description: "UUID of the attribute" })
  @ApiParam({ name: "id", description: "UUID of the block to duplicate" })
  @ApiCreatedResponse({ description: "The duplicated block", type: Block })
  @ApiBadRequestResponse({ description: "Root block cannot be duplicated" })
  @ApiNotFoundResponse({ description: "Block not found" })
  async duplicate(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Param("attributeId", ParseUUIDPipe) attributeId: string,
    @Param("id", ParseUUIDPipe) blockId: string,
    @Body() duplicateBlockDto: DuplicateBlockDto,
    @CurrentAuditActor() actor: AuditActor,
  ) {
    return this.blocksService.duplicate(
      eventId,
      attributeId,
      blockId,
      duplicateBlockDto,
      actor,
    );
  }

  @Patch(":id")
  @ApiOperation({ summary: "Update block" })
  @ApiParam({ name: "eventId", description: "UUID of the event" })
  @ApiParam({ name: "attributeId", description: "UUID of the attribute" })
  @ApiParam({ name: "id", description: "UUID of the block" })
  @ApiOkResponse({ description: "The updated block", type: Block })
  @ApiNotFoundResponse({ description: "Block not found" })
  async update(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Param("attributeId", ParseUUIDPipe) attributeId: string,
    @Param("id", ParseUUIDPipe) blockId: string,
    @Body() updateBlockDto: UpdateBlockDto,
    @CurrentAuditActor() actor: AuditActor,
  ) {
    return this.blocksService.update(
      eventId,
      attributeId,
      blockId,
      updateBlockDto,
      actor,
    );
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete block" })
  @ApiParam({ name: "eventId", description: "UUID of the event" })
  @ApiParam({ name: "attributeId", description: "UUID of the attribute" })
  @ApiParam({ name: "id", description: "UUID of the block" })
  @ApiNoContentResponse({ description: "Block successfully deleted" })
  @ApiNotFoundResponse({ description: "Block not found" })
  async remove(
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @Param("attributeId", ParseUUIDPipe) attributeId: string,
    @Param("id", ParseUUIDPipe) blockId: string,
    @CurrentAuditActor() actor: AuditActor,
  ) {
    return this.blocksService.remove(eventId, attributeId, blockId, actor);
  }
}
