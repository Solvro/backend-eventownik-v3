import { Attribute } from "src/attributes/entities/attribute.entity";
import { OpenCondition } from "src/generated/prisma/enums";

import { ApiProperty } from "@nestjs/swagger";

export class FormDefinitionWithAttribute {
  uuid: string;
  isRequired: boolean;
  order: number | null;
  attributeUuid: string | null;
  formUuid: string | null;
  createdAt: Date;
  updatedAt: Date;
  attribute: Attribute | null;
}

export class FormWithDefinitions {
  uuid: string;
  name: string;
  isEditable: boolean;
  isOpen: boolean;

  @ApiProperty({
    description:
      "Whether the form currently accepts submissions, taking the open condition, dates and participants limit into account.",
  })
  isCurrentlyOpen: boolean;

  closeOnParticipantsLimit: boolean;

  @ApiProperty({
    description:
      "Registration form only: whether a participant can register companions in the same submission.",
  })
  allowCompanions: boolean;

  @ApiProperty({
    description: "Maximum number of companions per registration.",
  })
  maxCompanions: number;

  @ApiProperty({ enum: OpenCondition })
  openCondition: OpenCondition;

  openDate: Date | null;
  closeDate: Date | null;
  description: string | null;
  order: number | null;
  eventUuid: string | null;
  createdAt: Date;
  updatedAt: Date;
  formDefinitions: FormDefinitionWithAttribute[];
}
