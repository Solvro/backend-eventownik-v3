import { UseGuards, applyDecorators } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiParam,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { ParticipantEventGuard } from "./participant-event.guard";
import { ParticipantJwtGuard } from "./participant-jwt.guard";

export const ParticipantEventAccess = () =>
  applyDecorators(
    UseGuards(ParticipantJwtGuard, ParticipantEventGuard),
    ApiBearerAuth(),
    ApiParam({ name: "eventId", description: "UUID of the event" }),
    ApiUnauthorizedResponse({ description: "Missing or invalid access token" }),
    ApiForbiddenResponse({
      description: "Logged-in participant is not registered in this event",
    }),
  );
