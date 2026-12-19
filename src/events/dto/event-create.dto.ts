import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsDate,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { EventLinkCreateDto } from "./event-link-create.dto";

export const PARTICIPANTS_LIMIT_MAX = 1_000_000;

export class EventCreateDto {
  @ApiProperty({
    description: "Name of the event",
    type: String,
    example: "Tech Conference 2023",
  })
  @IsString()
  readonly name!: string;

  @ApiProperty({
    description: "Start date of the event",
    type: String,
    example: "2022-12-12 12:12:12",
  })
  @Type(() => Date)
  @IsDate()
  startDate!: Date;

  @ApiProperty({
    description: "End date of the event",
    type: String,
    example: "2022-12-12 12:12:12",
  })
  @Type(() => Date)
  @IsDate()
  endDate!: Date;

  @ApiProperty({
    description: "Is the event public, defaults to false",
    type: Boolean,
    example: true,
  })
  @Transform(({ value }) => value === "true" || value === true)
  @IsBoolean()
  isPublic!: boolean;

  @ApiPropertyOptional({
    description:
      "Verification status of the public event, defaults to false. Only superadmins can set it; ignored for organizers.",
    type: Boolean,
    example: true,
  })
  @IsOptional()
  @Transform(({ value }) => value === "true" || value === true)
  @IsBoolean()
  isVerified?: boolean;

  @ApiPropertyOptional({
    description:
      "Featured status of the event, defaults to false. Only superadmins can set it; ignored for organizers.",
    type: Boolean,
    example: true,
  })
  @IsOptional()
  @Transform(({ value }) => value === "true" || value === true)
  @IsBoolean()
  isFeatured?: boolean;

  @ApiPropertyOptional({
    description: "Participants limit for the event",
    type: "integer",
    minimum: 1,
    maximum: PARTICIPANTS_LIMIT_MAX,
    nullable: true,
    example: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PARTICIPANTS_LIMIT_MAX)
  participantsLimit?: number | null;

  @ApiPropertyOptional({
    description: "Description of the event",
    type: String,
    example: "An exciting tech conference",
  })
  @IsOptional()
  @IsString()
  description?: string | null;

  @ApiPropertyOptional({
    description: "Primary color associated with the event",
    type: String,
    example: "#FF5733",
  })
  @IsOptional()
  @IsString()
  primaryColor?: string | null;

  @ApiPropertyOptional({
    description: "Organizer name of the event",
    type: String,
    example: "KN Solvro",
  })
  @IsOptional()
  @IsString()
  organizerName?: string | null;

  @ApiPropertyOptional({
    description: "Location of the event",
    type: String,
    example: "PWr, Poland",
  })
  @IsOptional()
  @IsString()
  location?: string | null;

  @ApiPropertyOptional({
    description: "Contact email for the event",
    type: String,
    example: "contact@eventownik.com",
  })
  @IsOptional()
  @IsString()
  @IsEmail()
  contactEmail?: string | null;

  @ApiPropertyOptional({
    description:
      "Plain text listing the recipients of participants' data. Shown on the registration form next to the GDPR consent",
    type: String,
    maxLength: 5000,
    example: "Your data is shared with KN Solvro and Example Sp. z o.o.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  dataRecipients?: string | null;

  @ApiProperty({
    description: "Unique slug for the event",
    type: String,
    example: "tech-conference-2023",
  })
  @IsString()
  @MinLength(3)
  slug!: string;

  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => EventLinkCreateDto)
  links?: EventLinkCreateDto[];
}
