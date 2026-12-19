import { buildEventPhotoUrl } from "src/events/utils/event-photo-url";
import { PrismaService } from "src/prisma/prisma.service";

import { Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { TicketPublic } from "./entities/ticket-public.entity";

@Injectable()
export class TicketPublicService {
  private readonly apiPublicUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    configService: ConfigService,
  ) {
    this.apiPublicUrl = configService.getOrThrow<string>("API_PUBLIC_URL");
  }

  async findByToken(eventSlug: string, token: string): Promise<TicketPublic> {
    const participant = await this.prisma.participant.findUnique({
      where: { ticketToken: token },
      select: {
        ticketToken: true,
        event: {
          select: {
            uuid: true,
            slug: true,
            name: true,
            startDate: true,
            endDate: true,
            location: true,
            primaryColor: true,
            photoKey: true,
            _count: { select: { tickets: true } },
          },
        },
      },
    });

    const event = participant?.event;
    if (
      participant === null ||
      event?.slug !== eventSlug ||
      event._count.tickets === 0
    ) {
      throw new NotFoundException("Ticket not found");
    }

    return {
      token: participant.ticketToken,
      event: {
        name: event.name,
        startDate: event.startDate,
        endDate: event.endDate,
        location: event.location,
        primaryColor: event.primaryColor,
        photoUrl:
          event.photoKey === null
            ? null
            : buildEventPhotoUrl(this.apiPublicUrl, event.uuid, event.photoKey),
      },
    };
  }
}
