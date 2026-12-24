import { BadRequestException } from "@nestjs/common";

import { assertAllowedFileType } from "./file-type.utility";

const ALLOWED = ["application/pdf", "image/png", "application/msword"];

const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");
const COMPOUND_FILE = Buffer.concat([
  Buffer.from("D0CF11E0A1B11AE1", "hex"),
  Buffer.alloc(1024),
]);
const DOC = Buffer.concat([
  COMPOUND_FILE,
  Buffer.from("WordDocument", "utf16le"),
]);

const file = (mimetype: string, buffer: Buffer) =>
  ({ mimetype, buffer }) as Express.Multer.File;

describe("assertAllowedFileType", () => {
  it("accepts a file whose content matches the declared type", async () => {
    await expect(
      assertAllowedFileType(file("application/pdf", PDF), ALLOWED),
    ).resolves.toBeUndefined();
  });

  it("accepts a legacy Word document", async () => {
    await expect(
      assertAllowedFileType(file("application/msword", DOC), ALLOWED),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["a type outside the allowlist", "text/html", Buffer.from("<html>")],
    ["a different allowed type", "image/png", PDF],
    ["unrecognized content", "application/pdf", Buffer.from("MZ fake")],
    ["an empty file", "application/pdf", Buffer.alloc(0)],
    [
      "another compound file declared as Word",
      "application/msword",
      COMPOUND_FILE,
    ],
  ])("rejects %s", async (_, mimetype, buffer) => {
    await expect(
      assertAllowedFileType(file(mimetype, buffer), ALLOWED),
    ).rejects.toThrow(BadRequestException);
  });
});
