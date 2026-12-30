import { ApiProperty } from "@nestjs/swagger";

export class BlockParticipant {
  @ApiProperty({ example: "123e4567-e89b-12d3-a456-426614174000" })
  uuid: string;

  @ApiProperty({ example: "participant@example.com" })
  email: string;
}
