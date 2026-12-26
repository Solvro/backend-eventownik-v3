import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  randomBytes,
} from "node:crypto";
import type { KeyObject } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export function encryptPrivateKey(
  privateKey: KeyObject,
  masterKey: Buffer,
  eventUuid: string,
): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, masterKey, iv, {
    authTagLength: TAG_LENGTH,
  });
  cipher.setAAD(Buffer.from(eventUuid));
  const ciphertext = Buffer.concat([
    cipher.update(privateKey.export({ format: "der", type: "pkcs8" })),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
    "base64",
  );
}

export function decryptPrivateKey(
  encrypted: string,
  masterKey: Buffer,
  eventUuid: string,
): KeyObject {
  const data = Buffer.from(encrypted, "base64");
  const decipher = createDecipheriv(
    ALGORITHM,
    masterKey,
    data.subarray(0, IV_LENGTH),
    { authTagLength: TAG_LENGTH },
  );
  decipher.setAAD(Buffer.from(eventUuid));
  decipher.setAuthTag(data.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
  const der = Buffer.concat([
    decipher.update(data.subarray(IV_LENGTH + TAG_LENGTH)),
    decipher.final(),
  ]);
  return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}
