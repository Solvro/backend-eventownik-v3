import { isUUID } from "class-validator";
import { PrismaService } from "src/prisma/prisma.service";

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";

import { ParticipantIdentity } from "./participants-jwt.strategy";

export interface EventParticipant {
  uuid: string;
  eventUuid: string;
}

export interface ParticipantEventRequest {
  params: Record<string, string | undefined>;
  user: ParticipantIdentity;
  participant?: EventParticipant;
}

@Injectable()
export class ParticipantEventGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<ParticipantEventRequest>();
    const eventUuid = request.params.eventId;

    const participant =
      eventUuid !== undefined && isUUID(eventUuid)
        ? await this.prisma.participant.findUnique({
            where: {
              email_eventUuid: { email: request.user.email, eventUuid },
            },
            select: { uuid: true, eventUuid: true },
          })
        : null;

    if (participant === null) {
      throw new ForbiddenException("You are not a participant of this event");
    }

    request.participant = participant;
    return true;
  }
}
