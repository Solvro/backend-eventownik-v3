import type { StoredFile } from "src/generated/prisma/client";
import { PrismaService } from "src/prisma/prisma.service";

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron, CronExpression } from "@nestjs/schedule";

import { StorageService } from "./storage.service";

const MS_PER_HOUR = 3_600_000;
const SWEEP_PAGE_SIZE = 50;

@Injectable()
export class StoredFilesReaperService {
  private readonly logger = new Logger(StoredFilesReaperService.name);
  private readonly ttlHours: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
    configService: ConfigService,
  ) {
    this.ttlHours = configService.getOrThrow<number>("UPLOAD_TTL_HOURS");
  }

  @Cron(CronExpression.EVERY_HOUR)
  async handleCron(): Promise<void> {
    try {
      await this.reap();
    } catch (error) {
      this.logger.error(`Error during reaping stored files: ${String(error)}`);
    }
  }

  /** Covers every bucket unless one is given */
  async reap(bucket?: string): Promise<void> {
    await this.markForDeletion(bucket);
    await this.deleteMarked(bucket);
  }

  /**
   * Has to stay a single filtered update, committed before any S3 call,
   * so a file can never be both claimed and deleted
   */
  private async markForDeletion(bucket?: string): Promise<void> {
    const expiryDate = new Date(Date.now() - this.ttlHours * MS_PER_HOUR);

    await this.prisma.storedFile.updateMany({
      where: {
        bucket,
        deletionStartedAt: null,
        OR: [
          { claimedAt: null, createdAt: { lt: expiryDate } },
          { releasedAt: { not: null } },
          // The owner was deleted, which sets the owner column to null
          {
            claimedAt: { not: null },
            ownerEventUuid: null,
            ownerParticipantUuid: null,
          },
        ],
      },
      data: { deletionStartedAt: new Date() },
    });
  }

  private async deleteMarked(bucket?: string): Promise<void> {
    let lastUuid: string | undefined;
    let page: StoredFile[];

    // Paging by uuid visits each file once per run, so failing ones cannot starve the rest
    do {
      page = await this.prisma.storedFile.findMany({
        where: {
          bucket,
          deletionStartedAt: { not: null },
          uuid: { gt: lastUuid },
        },
        orderBy: { uuid: "asc" },
        take: SWEEP_PAGE_SIZE,
      });
      await Promise.all(page.map(async (file) => this.deleteFile(file)));
      lastUuid = page.at(-1)?.uuid;
    } while (page.length === SWEEP_PAGE_SIZE);
  }

  private async deleteFile({
    uuid,
    bucket,
    key,
    thumbnailKey,
  }: StoredFile): Promise<void> {
    try {
      const keys = thumbnailKey === null ? [key] : [key, thumbnailKey];
      const deleted = await Promise.all(
        keys.map(async (objectKey) =>
          this.storageService.tryDelete(bucket, objectKey),
        ),
      );
      if (deleted.every(Boolean)) {
        await this.prisma.storedFile.deleteMany({ where: { uuid } });
      }
    } catch (error) {
      this.logger.error(
        `Failed to delete stored file ${uuid}: ${String(error)}`,
      );
    }
  }
}
