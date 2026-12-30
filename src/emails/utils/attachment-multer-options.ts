import type { ConfigService } from "@nestjs/config";
import type { MulterModuleOptions } from "@nestjs/platform-express";

export function createAttachmentMulterOptions(
  configService: ConfigService,
): MulterModuleOptions {
  return {
    limits: {
      // + 1 because busboy already rejects a file of exactly the limit
      fileSize:
        configService.getOrThrow<number>("EMAIL_ATTACHMENT_MAX_FILE_SIZE") + 1,
    },
    // Browsers send file names in UTF-8, multer reads them as latin1 by default
    defParamCharset: "utf8",
  };
}
