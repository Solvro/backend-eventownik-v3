import type { FileUsage, StoredFile } from "src/generated/prisma/client";
import { PrismaService } from "src/prisma/prisma.service";

import { Injectable } from "@nestjs/common";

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

function toUploaderColumns(uploader: FileUploader) {
  switch (uploader.type) {
    case "ORGANIZER":
    case "PARTICIPANT": {
      return { uploaderType: uploader.type, uploaderUuid: uploader.uuid };
    }
    case "ANONYMOUS": {
      return { uploaderType: uploader.type, formUuid: uploader.formUuid };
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
}
