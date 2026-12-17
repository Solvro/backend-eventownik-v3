import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
// eslint-disable-next-line unicorn/import-style
import { join } from "node:path";

import { ConfigService } from "@nestjs/config";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";

import { StorageService } from "./storage.service";

describe("StorageService", () => {
  let service: StorageService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StorageService,
        {
          provide: ConfigService,
          useValue: new ConfigService({
            STORAGE_DRIVER: "s3",
            S3_ENDPOINT: "http://localhost:9000",
            S3_REGION: "garage",
            S3_ACCESS_KEY: "test-access-key",
            S3_SECRET_KEY: "test-secret-key",
          }),
        },
      ],
    }).compile();

    service = module.get<StorageService>(StorageService);
  });

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  describe("getSignedUrl", () => {
    it("signs a path-style GET url that expires in an hour", async () => {
      const url = new URL(await service.getSignedUrl("forms", "some-key.png"));

      expect(url.pathname).toBe("/forms/some-key.png");
      expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
      expect(url.searchParams.get("X-Amz-Signature")).not.toBeNull();
    });
  });

  describe("extractKey", () => {
    const bucket = "forms";

    it("returns a bare key unchanged", () => {
      expect(service.extractKey(bucket, "some-key.png")).toBe("some-key.png");
    });

    it("extracts the key from a public url", () => {
      expect(
        service.extractKey(bucket, "http://localhost:9002/forms/some-key.png"),
      ).toBe("some-key.png");
    });

    it("extracts the key from a signed url of any host", () => {
      const signed =
        "https://s3.example.com/forms/some-key.png?X-Amz-Expires=3600&X-Amz-Signature=abc";
      expect(service.extractKey(bucket, signed)).toBe("some-key.png");
    });

    it("strips a doubled url prefix, self-healing an already-corrupted value", () => {
      const doubled =
        "http://localhost:9002/forms/http://localhost:9002/forms/some-key.png";
      expect(service.extractKey(bucket, doubled)).toBe("some-key.png");
    });

    it("returns a malformed url unchanged", () => {
      expect(service.extractKey(bucket, "http://")).toBe("http://");
    });
  });

  describe("local driver", () => {
    let local: StorageService;
    let directory: string;

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), "storage-spec-"));
      local = new StorageService(
        new ConfigService({
          STORAGE_DRIVER: "local",
          LOCAL_STORAGE_DIR: directory,
          API_PUBLIC_URL: "http://localhost:3333",
          JWT_SECRET: "secret",
        }),
      );
    });

    afterEach(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    it("stores, signs, resolves and deletes a file on disk", async () => {
      const key = await local.upload("forms", {
        originalname: "cv.pdf",
        buffer: Buffer.from("content"),
        mimetype: "application/pdf",
      } as Express.Multer.File);

      const path = local.resolveLocalPath("forms", key);
      expect(await readFile(path, "utf8")).toBe("content");

      const url = new URL(await local.getSignedUrl("forms", key));
      expect(url.pathname).toBe(`/api/v3/storage/forms/${key}`);
      expect(
        local.verifyLocalSignature(
          "forms",
          key,
          url.searchParams.get("expires") ?? "",
          url.searchParams.get("signature") ?? "",
        ),
      ).toBe(true);
      expect(
        local.verifyLocalSignature(
          "events",
          key,
          url.searchParams.get("expires") ?? "",
          url.searchParams.get("signature") ?? "",
        ),
      ).toBe(false);
      expect(local.extractKey("forms", url.toString())).toBe(key);

      await local.delete("forms", key);
      await expect(readFile(path)).rejects.toThrow();
    });

    it("rejects expired links and paths outside the storage directory", () => {
      expect(local.verifyLocalSignature("forms", "a.png", "1", "x")).toBe(
        false,
      );
      expect(() =>
        local.resolveLocalPath("forms", "../../etc/passwd"),
      ).toThrow();
      expect(() => local.resolveLocalPath("..", "passwd")).toThrow();
    });
  });
});
