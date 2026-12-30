import { fileTypeFromBuffer } from "file-type";

import { BadRequestException } from "@nestjs/common";

const LEGACY_WORD_MIME = "application/msword";
/** Container shared by all legacy Office files, `file-type` does not look inside it */
const COMPOUND_FILE_MIME = "application/x-cfb";
/** Every .doc file has a stream with this name */
const WORD_STREAM_NAME = Buffer.from("WordDocument", "utf16le");

async function detectMimeType(buffer: Buffer): Promise<string | undefined> {
  const detected = await fileTypeFromBuffer(buffer);
  if (
    detected?.mime === COMPOUND_FILE_MIME &&
    buffer.includes(WORD_STREAM_NAME)
  ) {
    return LEGACY_WORD_MIME;
  }
  return detected?.mime;
}

/**
 * Checks the declared mime type against the allowlist and against the content of the file.
 * The declared type alone comes from the client, so it can be anything.
 */
export async function assertAllowedFileType(
  file: Express.Multer.File,
  allowedMimes: string[],
): Promise<void> {
  if (!allowedMimes.includes(file.mimetype)) {
    throw new BadRequestException(
      `File type not allowed. Allowed types: ${allowedMimes.join(", ")}`,
    );
  }

  if ((await detectMimeType(file.buffer)) !== file.mimetype) {
    throw new BadRequestException(
      `File content does not match the declared type ${file.mimetype}`,
    );
  }
}
