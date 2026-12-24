import { ApiProperty } from "@nestjs/swagger";

export class EmailAttachmentUploadResponseDto {
  @ApiProperty({
    description:
      "UUID of the attachment, to be sent in attachmentIds of an email template",
  })
  attachmentToken: string;

  @ApiProperty({
    description:
      "Unix timestamp in milliseconds after which an unused attachment is deleted",
  })
  expiresAt: number;
}
