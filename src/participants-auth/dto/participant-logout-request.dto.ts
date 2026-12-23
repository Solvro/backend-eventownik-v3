import { IsNotEmpty, IsString } from "class-validator";

import { ApiProperty } from "@nestjs/swagger";

export class ParticipantLogoutRequestDto {
  @ApiProperty({
    description: "Refresh token for the session to revoke",
    example: "88336120fe463f6c22c49dfd831e4f71069c10e892fc933721fdab04655e61f4",
  })
  @IsString()
  @IsNotEmpty()
  refresh_token: string;
}
