import { PrismaService } from "src/prisma/prisma.service";
import { StorageService } from "src/storage/storage.service";

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron, CronExpression } from "@nestjs/schedule";

const MS_PER_HOUR = 3_600_000;

@Injectable()
export class EmailAttachmentsReaperService {
  private readonly logger = new Logger(EmailAttachmentsReaperService.name);
  private readonly bucket: string;
  private readonly ttlHours: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
    configService: ConfigService,
  ) {
    this.bucket = configService.getOrThrow<string>(
      "S3_BUCKET_EMAIL_ATTACHMENTS",
    );
    this.ttlHours = configService.getOrThrow<number>(
      "EMAIL_ATTACHMENT_TTL_HOURS",
    );
  }

  @Cron(CronExpression.EVERY_HOUR)
  async reapExpiredAttachments(): Promise<void> {
    const expiryDate = new Date(Date.now() - this.ttlHours * MS_PER_HOUR);

    try {
      const expired = await this.prisma.emailAttachment.findMany({
        where: { claimedAt: null, createdAt: { lt: expiryDate } },
        select: { uuid: true, fileKey: true },
      });

      let reaped = 0;
      for (const { uuid, fileKey } of expired) {
        // Checked again in the delete: a template saved in the meantime keeps its attachment
        const { count } = await this.prisma.emailAttachment.deleteMany({
          where: { uuid, claimedAt: null },
        });
        if (count === 0) {
          continue;
        }
        await this.storageService.delete(this.bucket, fileKey);
        reaped++;
      }

      if (reaped > 0) {
        this.logger.log(`Reaped ${String(reaped)} expired email attachments`);
      }
    } catch (error) {
      this.logger.error(
        `Error during reaping email attachments: ${String(error)}`,
      );
    }
  }
}
