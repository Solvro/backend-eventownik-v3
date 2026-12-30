import { Transform, Type, plainToInstance } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from "class-validator";
import { NormalizedEmail } from "src/common/decorators/normalized-email.decorator";

import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class ParticipantAttributeDto {
  @ApiProperty()
  @IsString()
  @IsUUID()
  attributeUuid: string;

  @ApiPropertyOptional({
    description:
      "The value must match the attribute type:\n" +
      "- text/select: string\n" +
      "- number: number\n" +
      "- multiSelect/block: string[] (Array of UUIDs or options)\n" +
      "- checkbox: boolean\n" +
      "- file: fileToken (UUID returned from upload endpoint)\n" +
      "- drawing: fileToken (UUID returned from upload endpoint; image uploads only)",
  })
  @IsOptional()
  value?: unknown;
}

function parseAttributes({ value }: { value: unknown }): unknown {
  if (value === null || value === undefined || value === "") {
    return [];
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      const array = Array.isArray(parsed) ? parsed : [parsed];
      return plainToInstance(ParticipantAttributeDto, array);
    } catch {
      return value;
    }
  }

  return value;
}

export class CompanionSubmissionDto {
  @ApiPropertyOptional({
    description:
      "Email of a new companion. Required on the registration form, ignored on other forms",
  })
  @IsOptional()
  @IsString()
  @IsEmail()
  @NormalizedEmail()
  email?: string;

  @ApiPropertyOptional({
    description:
      "UUID of an existing companion of the participant. Required on forms other than the registration form",
  })
  @IsOptional()
  @IsString()
  @IsUUID()
  participantId?: string;

  @ApiProperty({
    isArray: true,
    description:
      "Attributes of the companion, the same as the registration form attributes",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ParticipantAttributeDto)
  @Transform(parseAttributes)
  attributes: ParticipantAttributeDto[];
}

export class FormSubmitionDto {
  @ApiPropertyOptional({
    description:
      "Email of the participant. Required on the registration form, ignored on other forms (email can only be changed from the admin panel)",
  })
  @IsOptional()
  @IsString()
  @IsEmail()
  @Transform(({ value }) => (value === "" ? undefined : (value as string)))
  @NormalizedEmail()
  email?: string;

  @ApiPropertyOptional({
    description:
      "Edit token of the participant from the email link. Required on forms other than the registration form",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Transform(({ value }) => (value === "" ? undefined : (value as string)))
  editToken?: string;

  @ApiProperty({
    isArray: true,
    description: "Array of participant attributes with their values",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ParticipantAttributeDto)
  @Transform(parseAttributes)
  attributes: ParticipantAttributeDto[];

  @ApiPropertyOptional({
    description:
      "GDPR consent given by the participant. Must be true on the registration form, ignored on other forms",
  })
  @IsOptional()
  @IsBoolean()
  gdprConsent?: boolean;

  @ApiPropertyOptional({
    description:
      "Acceptance of the event terms. Must be true on the registration form when the event has a policy link, ignored otherwise",
  })
  @IsOptional()
  @IsBoolean()
  termsAccepted?: boolean;

  @ApiPropertyOptional({
    type: CompanionSubmissionDto,
    isArray: true,
    description:
      "Registration form (when the form allows companions): new people registered together with the participant, each with an email. Each companion is created as a separate participant (taking one place in the limit) linked to the registering participant. Only the registering participant gets the emails.\n\n" +
      "Other forms: answers of the participant's existing companions, each with its participantId. They are saved together with the participant's answers, all or nothing.",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CompanionSubmissionDto)
  companions?: CompanionSubmissionDto[];

  @ApiProperty({ description: "Cloudflare Turnstile response token" })
  @IsString()
  @IsNotEmpty()
  "cf-turnstile-response": string;
}
