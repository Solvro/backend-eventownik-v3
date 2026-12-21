import { PrismaService } from "src/prisma/prisma.service";

import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";

import { ParticipantIdentity } from "./participants-jwt.strategy";

@Injectable()
export class ParticipantEventGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      params: Record<string, string>;
      user: ParticipantIdentity;
    }>();

    const eventUuid = request.params["eventId"];

    const participant = await this.prisma.participant.findUnique({
      where: {
        email_eventUuid: {
          email: request.user.email,
          eventUuid: eventUuid,
        },
      },
    });

    if (participant === null) {
      return false;
    }

    return true;
  }
}
