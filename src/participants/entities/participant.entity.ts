import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { ParticipantAttribute } from "./participant-attribute.entity";
import { ParticipantEmailStatus } from "./participant-email-status.entity";

export class ParticipantReference {
  @ApiProperty({ description: "UUID of the participant" })
  uuid: string;

  @ApiProperty({ description: "Email of the participant" })
  email: string;
}

export class Participant {
  @ApiProperty({ description: "UUID of the participant" })
  uuid: string;

  @ApiProperty({ description: "Email of the participant" })
  email: string;

  @ApiProperty({ description: "Creation date" })
  createdAt: Date;

  @ApiProperty({
    isArray: true,
    description: "List of attributes associated with the participant",
  })
  attributes: ParticipantAttribute[];

  @ApiPropertyOptional({
    isArray: true,
    description: "List of email statuses for the participant",
  })
  emails?: ParticipantEmailStatus[];

  @ApiPropertyOptional({
    description:
      "Whether GDPR consent was recorded for the participant. Returned by the list and detail endpoints",
  })
  gdprConsent?: boolean;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description:
      "When GDPR consent was given, null if none was recorded. Returned by the list and detail endpoints",
  })
  gdprConsentAt?: Date | null;

  @ApiPropertyOptional({
    type: ParticipantReference,
    nullable: true,
    description:
      "The participant who registered this participant as their companion, null when registered on their own. Returned by the list and detail endpoints",
  })
  companionOf?: ParticipantReference | null;

  @ApiPropertyOptional({
    type: ParticipantReference,
    isArray: true,
    description:
      "Companions registered together with this participant. Returned by the list and detail endpoints, and by the registration form submission",
  })
  companions?: ParticipantReference[];
}
