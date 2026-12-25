import { IsEmail, IsNotEmpty, Matches } from "class-validator";
import { NormalizedEmail } from "src/common/decorators/normalized-email.decorator";

import { ApiProperty } from "@nestjs/swagger";

export class CodeVerificationRequestDTO {
  @ApiProperty({
    description: "Email of the participant",
    example: "participant@example.com",
  })
  @NormalizedEmail()
  @IsNotEmpty()
  @IsEmail()
  email: string;

  @ApiProperty({
    description: "6-digit login code",
    example: "141927",
    pattern: "^[0-9]{6}$",
  })
  @Matches(/^\d{6}$/, { message: "code must be a 6-digit number" })
  code: string;
}
