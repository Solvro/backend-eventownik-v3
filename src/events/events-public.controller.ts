import { Response } from "express";
import { ApiPaginatedResponse } from "src/common/decorators/api-paginated-response.decorator";
import { PageDto } from "src/common/dto/page.dto";

import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiFoundResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";

import { EventListingDto } from "./dto/event-listing.dto";
import { EventWithParticipantCount } from "./dto/event-with-participant-count.dto";
import { EventsService } from "./events.service";

@ApiTags("Public")
@Controller("public/events")
export class PublicEventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Get("")
  @ApiOperation({
    summary: "Get list of public events with pagination and filtering",
  })
  @ApiPaginatedResponse(EventWithParticipantCount)
  async findAllPublic(
    @Query() dto: EventListingDto,
  ): Promise<PageDto<EventWithParticipantCount>> {
    return this.eventsService.findAllPublic(dto);
  }

  @Get(":slug")
  @ApiOperation({ summary: "Get public event by slug" })
  @ApiParam({ name: "slug", description: "Event slug" })
  @ApiOkResponse({
    description: "The public event",
    type: EventWithParticipantCount,
  })
  async findOnePublic(
    @Param("slug") slug: string,
  ): Promise<EventWithParticipantCount> {
    return this.eventsService.findOnePublic(slug);
  }

  @Get(":eventUuid/photo/:photoKey")
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @ApiOperation({
    summary: "Redirect to a short-lived signed URL of the event photo",
  })
  @ApiParam({ name: "eventUuid", description: "UUID of the event" })
  @ApiParam({
    name: "photoKey",
    description: "Current storage key of the photo",
  })
  @ApiFoundResponse({ description: "Redirect to the photo in storage" })
  @ApiNotFoundResponse({
    description: "Event not found or the photo key is not the current one",
  })
  async redirectToPhoto(
    @Param("eventUuid", ParseUUIDPipe) eventUuid: string,
    @Param("photoKey") photoKey: string,
    @Res() response: Response,
  ): Promise<void> {
    const url = await this.eventsService.getPhotoDownloadUrl(
      eventUuid,
      photoKey,
    );
    response.set("Cache-Control", "public, max-age=3000");
    response.redirect(url);
  }
}
