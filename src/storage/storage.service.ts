import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
// eslint-disable-next-line unicorn/import-style
import { extname, join, resolve, sep } from "node:path";

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

const SIGNED_URL_TTL_SECONDS = 3600;
const ABSOLUTE_URL_PATTERN = /^https?:\/\//i;
const LOCAL_STORAGE_ROUTE = "api/v3/storage";

export type StorageDriver = "s3" | "local";

@Injectable()
export class StorageService {
  private readonly client: S3Client | null;
  private readonly driver: StorageDriver;
  private readonly localDirectory: string;
  private readonly logger = new Logger(StorageService.name);

  constructor(private readonly configService: ConfigService) {
    this.driver =
      this.configService.get<string>("STORAGE_DRIVER") === "local"
        ? "local"
        : "s3";
    this.localDirectory = resolve(
      this.configService.get<string>("LOCAL_STORAGE_DIR") ?? "./uploads",
    );
    this.client =
      this.driver === "s3"
        ? new S3Client({
            endpoint: this.configService.getOrThrow<string>("S3_ENDPOINT"),
            region: this.configService.getOrThrow<string>("S3_REGION"),
            forcePathStyle: true,
            credentials: {
              accessKeyId:
                this.configService.getOrThrow<string>("S3_ACCESS_KEY"),
              secretAccessKey:
                this.configService.getOrThrow<string>("S3_SECRET_KEY"),
            },
          })
        : null;
  }

  get isLocal(): boolean {
    return this.driver === "local";
  }

  async getSignedUrl(bucket: string, key: string): Promise<string> {
    if (this.client === null) {
      return this.getLocalSignedUrl(bucket, key);
    }
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { expiresIn: SIGNED_URL_TTL_SECONDS },
    );
  }

  extractKey(bucket: string, value: string): string {
    const bucketPrefix = `${bucket}/`;
    const localPrefix = `${LOCAL_STORAGE_ROUTE}/${bucketPrefix}`;
    let key = value;
    while (ABSOLUTE_URL_PATTERN.test(key)) {
      let path: string;
      try {
        path = new URL(key).pathname.slice(1);
      } catch {
        return key;
      }
      if (path.startsWith(localPrefix)) {
        key = path.slice(localPrefix.length);
      } else if (path.startsWith(bucketPrefix)) {
        key = path.slice(bucketPrefix.length);
      } else {
        key = path;
      }
    }
    return key;
  }

  async upload(bucket: string, file: Express.Multer.File): Promise<string> {
    const extension = extname(file.originalname);
    const key = `${String(Date.now())}-${String(Math.round(Math.random() * 1e9))}${extension}`;

    if (this.client === null) {
      const path = this.resolveLocalPath(bucket, key);
      await mkdir(join(this.localDirectory, bucket), { recursive: true });
      await writeFile(path, file.buffer);
      return key;
    }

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

  async delete(bucket: string, key: string): Promise<void> {
    try {
      if (this.client === null) {
        await rm(this.resolveLocalPath(bucket, key), { force: true });
        return;
      }
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
    } catch (error) {
      this.logger.error(
        `Failed to delete object ${key} from bucket ${bucket}: ${String(error)}`,
      );
    }
  }

  /**
   * Resolves a file of the local driver. Throws when the path would leave the storage directory.
   */
  resolveLocalPath(bucket: string, key: string): string {
    const bucketDirectory = resolve(this.localDirectory, bucket);
    const path = resolve(bucketDirectory, key);
    if (
      !bucketDirectory.startsWith(this.localDirectory + sep) ||
      !path.startsWith(bucketDirectory + sep)
    ) {
      throw new Error("Invalid storage path");
    }
    return path;
  }

  verifyLocalSignature(
    bucket: string,
    key: string,
    expires: string,
    signature: string,
  ): boolean {
    const expiresAt = Number(expires);
    if (!Number.isFinite(expiresAt) || expiresAt * 1000 < Date.now()) {
      return false;
    }
    const expected = Buffer.from(this.sign(bucket, key, expiresAt));
    const received = Buffer.from(signature);
    return (
      expected.length === received.length && timingSafeEqual(expected, received)
    );
  }

  private getLocalSignedUrl(bucket: string, key: string): string {
    const expiresAt = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    const url = new URL(
      `${LOCAL_STORAGE_ROUTE}/${encodeURIComponent(bucket)}/${encodeURIComponent(key)}`,
      `${this.configService.getOrThrow<string>("API_PUBLIC_URL").replace(/\/+$/, "")}/`,
    );
    url.searchParams.set("expires", String(expiresAt));
    url.searchParams.set("signature", this.sign(bucket, key, expiresAt));
    return url.toString();
  }

  private sign(bucket: string, key: string, expiresAt: number): string {
    return createHmac(
      "sha256",
      this.configService.getOrThrow<string>("JWT_SECRET"),
    )
      .update(`${bucket}/${key}:${String(expiresAt)}`)
      .digest("hex");
  }
}
