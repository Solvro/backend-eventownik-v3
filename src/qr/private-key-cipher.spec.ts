import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";

import { decryptPrivateKey, encryptPrivateKey } from "./private-key-cipher";

describe("private key cipher", () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const masterKey = randomBytes(32);
  const eventUuid = randomUUID();
  const encrypted = encryptPrivateKey(privateKey, masterKey, eventUuid);

  it("decrypts what it encrypted", () => {
    const decrypted = decryptPrivateKey(encrypted, masterKey, eventUuid);
    expect(decrypted.equals(privateKey)).toBe(true);
  });

  it("does not contain the key in plaintext and uses a fresh IV", () => {
    const der = privateKey.export({ format: "der", type: "pkcs8" });
    const seed = der.subarray(-32);
    expect(Buffer.from(encrypted, "base64").includes(seed)).toBe(false);
    expect(encryptPrivateKey(privateKey, masterKey, eventUuid)).not.toBe(
      encrypted,
    );
  });

  it("throws for another master key", () => {
    expect(() =>
      decryptPrivateKey(encrypted, randomBytes(32), eventUuid),
    ).toThrow();
  });

  it("throws for another event", () => {
    expect(() =>
      decryptPrivateKey(encrypted, masterKey, randomUUID()),
    ).toThrow();
  });

  it("throws for changed data", () => {
    const data = Buffer.from(encrypted, "base64");
    data[data.length - 1] ^= 1;
    expect(() =>
      decryptPrivateKey(data.toString("base64"), masterKey, eventUuid),
    ).toThrow();
  });
});
