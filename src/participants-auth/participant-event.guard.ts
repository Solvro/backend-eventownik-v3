import { isUUID } from "class-validator";
import { PrismaService } from "src/prisma/prisma.service";

import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";

import { ParticipantIdentity } from "./participants-jwt.strategy";

@Injectable()
export class ParticipantEventGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      params?: Record<string, string | undefined>;
      user?: ParticipantIdentity;
    }>();

    const email = request.user?.email;
    const eventUuid = request.params?.eventId;

    if (email === undefined || email === "") {
      return false;
    }

    if (eventUuid === undefined || !isUUID(eventUuid)) {
      return false;
    }

    const participant = await this.prisma.participant.findFirst({
      where: {
        eventUuid,
        email: {
          equals: email,
          mode: "insensitive",
        },
      },
      select: { uuid: true },
    });

    return participant !== null;
  }
}
