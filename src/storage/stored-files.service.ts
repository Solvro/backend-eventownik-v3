import type {
  FileUsage,
  Prisma,
  StoredFile,
} from "src/generated/prisma/client";
import { PrismaService } from "src/prisma/prisma.service";

import { ConflictException, Injectable } from "@nestjs/common";

import { StorageService } from "./storage.service";

export type FileUploader =
  | { type: "ORGANIZER" | "PARTICIPANT"; uuid: string }
  | { type: "ANONYMOUS"; formUuid: string };

export interface UploadStoredFileInput {
  bucket: string;
  file: Express.Multer.File;
  thumbnail?: Express.Multer.File;
  usage: FileUsage;
  eventUuid: string;
  uploader: FileUploader;
  sourceIp?: string;
}

export type FileOwner =
  | { eventUuid: string; participantUuid?: never }
  | { participantUuid: string; eventUuid?: never };

export interface ClaimStoredFileInput {
  eventUuid: string;
  usage: FileUsage;
  uploader: FileUploader;
  owner: FileOwner;
}

function toUploaderColumns(uploader: FileUploader) {
  switch (uploader.type) {
    case "ORGANIZER":
    case "PARTICIPANT": {
      return { uploaderType: uploader.type, uploaderUuid: uploader.uuid };
    }
    case "ANONYMOUS": {
      return { uploaderType: uploader.type, formUuid: uploader.formUuid };
    }
    default: {
      throw new Error("Unknown uploader type for a stored file");
    }
  }
}

function toOwnerColumns(owner: FileOwner) {
  return owner.participantUuid === undefined && "eventUuid" in owner
    ? { ownerEventUuid: owner.eventUuid }
    : { ownerParticipantUuid: owner.participantUuid };
}

/** Prisma drops undefined filters, and a null owner leaves a claim the reaper deletes */
function assertPresent(values: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined || value === null) {
      throw new Error(`Missing ${name} for a stored file`);
    }
  }
}

@Injectable()
export class StoredFilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
  ) {}

  /** Stores the objects and an unclaimed row, validating the file is up to the caller */
  async upload({
    bucket,
    file,
    thumbnail,
    uploader,
    ...details
  }: UploadStoredFileInput): Promise<StoredFile> {
    const key = await this.storageService.upload(bucket, file);
    const uploadedKeys = [key];

    try {
      let thumbnailKey: string | undefined;
      if (thumbnail !== undefined) {
        thumbnailKey = await this.storageService.upload(bucket, thumbnail);
        uploadedKeys.push(thumbnailKey);
      }

      return await this.prisma.storedFile.create({
        data: {
          ...details,
          ...toUploaderColumns(uploader),
          bucket,
          key,
          thumbnailKey,
          originalName: file.originalname,
          mimeType: file.mimetype,
          size: file.size,
        },
      });
    } catch (error) {
      await Promise.all(
        uploadedKeys.map(async (uploadedKey) =>
          this.storageService.delete(bucket, uploadedKey),
        ),
      );
      throw error;
    }
  }

  /** Has to stay a single filtered update, so it cannot race other claims or the reaper */
  async claim(
    tx: Prisma.TransactionClient,
    fileUuid: string,
    { eventUuid, usage, uploader, owner }: ClaimStoredFileInput,
  ): Promise<StoredFile> {
    const uploaderColumns = toUploaderColumns(uploader);
    const ownerColumns = toOwnerColumns(owner);
    assertPresent({
      fileUuid,
      eventUuid,
      usage,
      ...uploaderColumns,
      ...ownerColumns,
    });

    const claimedFiles = await tx.storedFile.updateManyAndReturn({
      where: {
        uuid: fileUuid,
        claimedAt: null,
        releasedAt: null,
        deletionStartedAt: null,
        eventUuid,
        usage,
        ...uploaderColumns,
      },
      data: { claimedAt: new Date(), ...ownerColumns },
    });

    const claimed = claimedFiles.at(0);
    if (claimed === undefined) {
      throw new ConflictException(`File ${fileUuid} cannot be claimed`);
    }
    return claimed;
  }

  /** Marks the file for the reaper, authorizing the caller is up to the caller */
  async release(tx: Prisma.TransactionClient, fileUuid: string): Promise<void> {
    assertPresent({ fileUuid });

    await tx.storedFile.updateMany({
      where: { uuid: fileUuid, releasedAt: null },
      data: { releasedAt: new Date() },
    });
  }
}
