import { S3Client } from "@aws-sdk/client-s3";

import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";

import { StorageService } from "./storage.service";

describe("StorageService", () => {
  let service: StorageService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [StorageService, ConfigService],
    }).compile();

    service = module.get<StorageService>(StorageService);
  });

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  describe("deleting objects", () => {
    let send: jest.SpyInstance;
    let logError: jest.SpyInstance;

    beforeEach(() => {
      send = jest.spyOn(S3Client.prototype, "send");
      logError = jest.spyOn(Logger.prototype, "error").mockImplementation();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("delete resolves and logs when S3 fails", async () => {
      send.mockRejectedValue(new Error("S3 down"));

      await expect(
        service.delete("forms", "some-key.png"),
      ).resolves.toBeUndefined();
      expect(logError).toHaveBeenCalled();
    });

    it("tryDelete returns false when S3 fails", async () => {
      send.mockRejectedValue(new Error("S3 down"));

      await expect(service.tryDelete("forms", "some-key.png")).resolves.toBe(
        false,
      );
      expect(logError).toHaveBeenCalled();
    });

    it("tryDelete returns true when S3 confirms", async () => {
      send.mockResolvedValue({});

      await expect(service.tryDelete("forms", "some-key.png")).resolves.toBe(
        true,
      );
    });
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
});
