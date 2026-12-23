import { ApiProperty } from "@nestjs/swagger";

export class ParticipantLogoutResponseDto {
  @ApiProperty({
    example: "Logged out successfully",
  })
  message: string;
}
