import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
// eslint-disable-next-line unicorn/import-style
import { extname } from "node:path";

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

const SIGNED_URL_TTL_SECONDS = 3600;
const ABSOLUTE_URL_PATTERN = /^https?:\/\//i;

@Injectable()
export class StorageService {
  private readonly client: S3Client;
  private readonly logger = new Logger(StorageService.name);

  constructor(private readonly configService: ConfigService) {
    this.client = new S3Client({
      endpoint: this.configService.getOrThrow<string>("S3_ENDPOINT"),
      region: this.configService.getOrThrow<string>("S3_REGION"),
      forcePathStyle: true,
      credentials: {
        accessKeyId: this.configService.getOrThrow<string>("S3_ACCESS_KEY"),
        secretAccessKey: this.configService.getOrThrow<string>("S3_SECRET_KEY"),
      },
    });
  }

  async getSignedUrl(bucket: string, key: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { expiresIn: SIGNED_URL_TTL_SECONDS },
    );
  }

  extractKey(bucket: string, value: string): string {
    const bucketPrefix = `${bucket}/`;
    let key = value;
    while (ABSOLUTE_URL_PATTERN.test(key)) {
      let path: string;
      try {
        path = new URL(key).pathname.slice(1);
      } catch {
        return key;
      }
      key = path.startsWith(bucketPrefix)
        ? path.slice(bucketPrefix.length)
        : path;
    }
    return key;
  }

  async upload(bucket: string, file: Express.Multer.File): Promise<string> {
    const key = this.createKey(file.originalname);

    await this.client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
      }),
    );

    return key;
  }

  async download(bucket: string, key: string): Promise<Buffer> {
    const { Body } = await this.client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key }),
    );
    if (Body === undefined) {
      throw new Error(`Object ${key} in bucket ${bucket} has no body`);
    }

    return Buffer.from(await Body.transformToByteArray());
  }

  /** Copies an object within the bucket and returns the key of the copy */
  async copy(bucket: string, sourceKey: string): Promise<string> {
    const key = this.createKey(sourceKey);

    await this.client.send(
      new CopyObjectCommand({
        Bucket: bucket,
        Key: key,
        CopySource: `${bucket}/${encodeURIComponent(sourceKey)}`,
      }),
    );

    return key;
  }

  private createKey(fileName: string): string {
    return `${String(Date.now())}-${String(Math.round(Math.random() * 1e9))}${extname(fileName)}`;
  }

  async delete(bucket: string, key: string): Promise<void> {
    await this.tryDelete(bucket, key);
  }

  async tryDelete(bucket: string, key: string): Promise<boolean> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
      return true;
    } catch (error) {
      this.logger.error(
        `Failed to delete object ${key} from bucket ${bucket}: ${String(error)}`,
      );
      return false;
    }
  }
}
