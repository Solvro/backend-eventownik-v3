import { ApiProperty } from "@nestjs/swagger";

import { Event } from "../entities/event.entity";

export class EventWithParticipantCount extends Event {
  @ApiProperty()
  registeredParticipantCount!: number;
}
