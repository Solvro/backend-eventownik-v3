import { assertAllowedFileType } from "src/common/utils/file-type.utility";
import type { EmailAttachment, Prisma } from "src/generated/prisma/client";
import { PrismaService } from "src/prisma/prisma.service";
import { StorageService } from "src/storage/storage.service";

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { EmailAttachmentUploadResponseDto } from "./dto/email-attachment-upload-response.dto";

const MS_PER_HOUR = 3_600_000;

type AttachmentFile = Pick<
  EmailAttachment,
  "fileKey" | "originalName" | "mimeType" | "size"
>;

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

@Injectable()
export class EmailAttachmentsService {
  private readonly bucket: string;
  private readonly maxFileSize: number;
  private readonly maxTotalSize: number;
  private readonly maxCount: number;
  private readonly allowedMimes: string[];
  private readonly ttlHours: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
    configService: ConfigService,
  ) {
    this.bucket = configService.getOrThrow<string>(
      "S3_BUCKET_EMAIL_ATTACHMENTS",
    );
    this.maxFileSize = configService.getOrThrow<number>(
      "EMAIL_ATTACHMENT_MAX_FILE_SIZE",
    );
    this.maxTotalSize = configService.getOrThrow<number>(
      "EMAIL_ATTACHMENT_MAX_TOTAL_SIZE",
    );
    this.maxCount = configService.getOrThrow<number>(
      "EMAIL_ATTACHMENT_MAX_COUNT",
    );
    this.allowedMimes = configService
      .getOrThrow<string>("EMAIL_ATTACHMENT_ALLOWED_MIME")
      .split(",")
      .map((mime) => mime.trim());
    this.ttlHours = configService.getOrThrow<number>(
      "EMAIL_ATTACHMENT_TTL_HOURS",
    );
  }

  async upload(
    eventUuid: string,
    file: Express.Multer.File | undefined,
  ): Promise<EmailAttachmentUploadResponseDto> {
    if (file === undefined) {
      throw new BadRequestException("File is required");
    }
    // multer can let through a small file just above its limit
    if (file.size > this.maxFileSize) {
      throw new PayloadTooLargeException(
        `File size exceeds maximum of ${String(this.maxFileSize)} bytes`,
      );
    }
    await assertAllowedFileType(file, this.allowedMimes);
    await this.assertEventExists(eventUuid);

    const fileKey = await this.storageService.upload(this.bucket, file);

    let attachment: EmailAttachment;
    try {
      attachment = await this.prisma.emailAttachment.create({
        data: {
          fileKey,
          originalName: file.originalname,
          mimeType: file.mimetype,
          size: file.size,
        },
      });
    } catch (error) {
      await this.storageService.delete(this.bucket, fileKey);
      throw error;
    }

    return {
      attachmentToken: attachment.uuid,
      expiresAt: attachment.createdAt.getTime() + this.ttlHours * MS_PER_HOUR,
    };
  }

  async removeUnclaimed(
    eventUuid: string,
    attachmentUuid: string,
  ): Promise<void> {
    await this.assertEventExists(eventUuid);

    const attachment = await this.prisma.emailAttachment.findUnique({
      where: { uuid: attachmentUuid },
    });
    if (attachment === null) {
      throw new NotFoundException("Attachment does not exist");
    }

    // The condition is a part of the delete, the attachment can be claimed in the meantime
    const { count } = await this.prisma.emailAttachment.deleteMany({
      where: { uuid: attachmentUuid, claimedAt: null },
    });
    if (count === 0) {
      throw new ConflictException(
        "Attachment is already used by an email template",
      );
    }

    await this.deleteFiles([attachment]);
  }

  async findForEmail(
    tx: Prisma.TransactionClient,
    emailUuid: string,
  ): Promise<EmailAttachment[]> {
    return tx.emailAttachment.findMany({
      where: { emailUuid },
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * Makes `attachmentUuids` the complete list of attachments of the template: claims the new ones
   * and deletes rows of the ones left out. Files of the deleted rows have to be removed
   * by the caller with `deleteFiles`, once the transaction is committed.
   */
  async setForEmail(
    tx: Prisma.TransactionClient,
    emailUuid: string,
    attachmentUuids: string[],
  ): Promise<EmailAttachment[]> {
    if (attachmentUuids.length > this.maxCount) {
      throw new BadRequestException(
        `An email can have at most ${String(this.maxCount)} attachments`,
      );
    }

    await tx.emailAttachment.deleteMany({
      where: { emailUuid, uuid: { notIn: attachmentUuids } },
    });
    await tx.emailAttachment.updateMany({
      where: { uuid: { in: attachmentUuids }, claimedAt: null },
      data: { emailUuid, claimedAt: new Date() },
    });

    const attachments = await this.findForEmail(tx, emailUuid);
    if (attachments.length !== attachmentUuids.length) {
      throw new BadRequestException(
        "One or more attachments do not exist or are already used by another email template",
      );
    }

    const totalSize = attachments.reduce((sum, { size }) => sum + size, 0);
    if (totalSize > this.maxTotalSize) {
      throw new BadRequestException(
        `Total size of attachments exceeds maximum of ${String(this.maxTotalSize)} bytes`,
      );
    }

    return attachments;
  }

  /** Copies files of the template's attachments, so that no two templates share a file */
  async copyFiles(
    eventUuid: string,
    emailUuid: string,
  ): Promise<AttachmentFile[]> {
    const attachments = await this.prisma.emailAttachment.findMany({
      where: { emailUuid, email: { eventUuid } },
      orderBy: { createdAt: "asc" },
    });

    const copies: AttachmentFile[] = [];
    try {
      for (const { fileKey, originalName, mimeType, size } of attachments) {
        copies.push({
          fileKey: await this.storageService.copy(this.bucket, fileKey),
          originalName,
          mimeType,
          size,
        });
      }
    } catch (error) {
      await this.deleteFiles(copies);
      throw error;
    }
    return copies;
  }

  async createForEmail(
    tx: Prisma.TransactionClient,
    emailUuid: string,
    files: AttachmentFile[],
  ): Promise<EmailAttachment[]> {
    const attachments: EmailAttachment[] = [];
    for (const file of files) {
      attachments.push(
        await tx.emailAttachment.create({
          data: { ...file, emailUuid, claimedAt: new Date() },
        }),
      );
    }
    return attachments;
  }

  async deleteFiles(files: Pick<EmailAttachment, "fileKey">[]): Promise<void> {
    await Promise.all(
      files.map(async ({ fileKey }) =>
        this.storageService.delete(this.bucket, fileKey),
      ),
    );
  }

  async getMailAttachments(emailUuid: string): Promise<MailAttachment[]> {
    const attachments = await this.findForEmail(this.prisma, emailUuid);
    return Promise.all(
      attachments.map(async ({ fileKey, originalName, mimeType }) => ({
        filename: originalName,
        content: await this.storageService.download(this.bucket, fileKey),
        contentType: mimeType,
      })),
    );
  }

  private async assertEventExists(eventUuid: string): Promise<void> {
    const event = await this.prisma.event.findUnique({
      where: { uuid: eventUuid },
      select: { uuid: true },
    });
    if (event === null) {
      throw new NotFoundException("Event does not exist");
    }
  }
}
