import type { Response } from "express";
import { existsSync } from "node:fs";

import {
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Query,
  Res,
} from "@nestjs/common";
import {
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";

import { StorageService } from "./storage.service";

/**
 * Serves files of the local storage driver (STORAGE_DRIVER=local) through signed links,
 * the same way S3 presigned URLs work.
 */
@ApiTags("Storage")
@Controller("storage")
export class StorageController {
  constructor(private readonly storageService: StorageService) {}

  @Get(":bucket/:key")
  @ApiOperation({ summary: "Download a locally stored file by a signed link" })
  @ApiParam({ name: "bucket", description: "Storage bucket" })
  @ApiParam({ name: "key", description: "Storage key of the file" })
  @ApiQuery({ name: "expires", description: "Unix time the link expires at" })
  @ApiQuery({ name: "signature", description: "Signature of the link" })
  @ApiOkResponse({ description: "The file" })
  @ApiForbiddenResponse({ description: "Invalid or expired signature" })
  @ApiNotFoundResponse({ description: "File not found" })
  download(
    @Param("bucket") bucket: string,
    @Param("key") key: string,
    @Query("expires") expires: string,
    @Query("signature") signature: string,
    @Res() response: Response,
  ) {
    if (!this.storageService.isLocal) {
      throw new NotFoundException();
    }
    if (
      !this.storageService.verifyLocalSignature(bucket, key, expires, signature)
    ) {
      throw new ForbiddenException("Invalid or expired link");
    }
    let path: string;
    try {
      path = this.storageService.resolveLocalPath(bucket, key);
    } catch {
      throw new NotFoundException();
    }
    if (!existsSync(path)) {
      throw new NotFoundException();
    }
    response.sendFile(path);
  }
}
