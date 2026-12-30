import { ApiProperty } from "@nestjs/swagger";

import { Block } from "../entities/block.entity";

export class BlockWithParticipantCount extends Block {
  @ApiProperty({ example: 5 })
  blockParticipantCount: number;

  @ApiProperty({ isArray: true, type: () => BlockWithParticipantCount })
  declare children: BlockWithParticipantCount[];
}
