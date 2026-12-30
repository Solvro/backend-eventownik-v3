import { ApiProperty } from "@nestjs/swagger";

export class ParticipantTokenResponseDto {
  @ApiProperty({
    description: "JWT access token, valid for about 60 minutes",
    example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  })
  access_token: string;

  @ApiProperty({
    description:
      "Refresh token of this device, valid for 90 days since its last use",
  })
  refresh_token: string;
}
