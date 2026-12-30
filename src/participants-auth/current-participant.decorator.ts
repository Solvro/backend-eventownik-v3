import { createParamDecorator } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";

import type {
  EventParticipant,
  ParticipantEventRequest,
} from "./participant-event.guard";

export const CurrentParticipant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): EventParticipant | undefined =>
    context.switchToHttp().getRequest<ParticipantEventRequest>().participant,
);
