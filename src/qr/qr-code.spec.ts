import { generateKeyPairSync, randomUUID, sign } from "node:crypto";

import {
  QR_CODE_MAX_LENGTH,
  exportPublicKey,
  signQrCode,
  verifyQrCode,
} from "./qr-code";
import type { QrPayload } from "./qr-code";

const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const NOW = new Date("2027-01-10T12:00:00.000Z");
const NOW_SECONDS = NOW.getTime() / 1000;
const INVALID = { valid: false, reason: "INVALID" };

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

describe("QR code", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = exportPublicKey(publicKey);
  const payload: QrPayload = {
    v: 1,
    participantUuid: randomUUID(),
    eventUuid: randomUUID(),
    iat: NOW_SECONDS - 60,
    exp: NOW_SECONDS + 60,
  };
  const code = signQrCode(payload, privateKey);
  const [body, signature] = code.split(".");

  const signBody = (value: string) =>
    `${value}.${sign(null, Buffer.from(value), privateKey).toString("base64url")}`;
  const check = (
    value: string,
    eventUuid = payload.eventUuid,
    now: Date = NOW,
  ) => verifyQrCode(value, key, eventUuid, now);

  it("verifies a signed code with only the public key string", () => {
    expect(key).toMatch(/^[\w-]{43}$/);
    expect(check(code)).toEqual({ valid: true, payload });
  });

  it("has the documented format and only the agreed fields", () => {
    expect(code).toMatch(/^[\w-]+\.[\w-]{86}$/);
    expect(code.length).toBeLessThan(QR_CODE_MAX_LENGTH);
    expect(JSON.parse(Buffer.from(body, "base64url").toString())).toEqual(
      payload,
    );

    const withExtra = { ...payload, email: "a@example.com" };
    expect(signQrCode(withExtra, privateKey)).toBe(code);
  });

  it("rejects a changed payload with the original signature", () => {
    const changed = encode({ ...payload, participantUuid: randomUUID() });
    expect(check(`${changed}.${signature}`)).toEqual(INVALID);
  });

  it("rejects a change of any single character", () => {
    for (let index = 0; index < code.length; index++) {
      const next = BASE64URL[(BASE64URL.indexOf(code[index]) + 1) % 64];
      const changed = code.slice(0, index) + next + code.slice(index + 1);
      expect(check(changed)).toEqual(INVALID);
    }
  });

  it("rejects a code signed with another key", () => {
    const other = generateKeyPairSync("ed25519");
    expect(check(signQrCode(payload, other.privateKey))).toEqual(INVALID);
  });

  it("rejects a correctly signed code of another event", () => {
    expect(check(code, randomUUID())).toEqual(INVALID);
  });

  it("rejects correctly signed content with an unknown version or shape", () => {
    expect(check(signBody(encode({ ...payload, v: 2 })))).toEqual(INVALID);
    expect(check(signBody(encode({ ...payload, exp: "never" })))).toEqual(
      INVALID,
    );
    expect(check(signBody(encode(null)))).toEqual(INVALID);
  });

  it.each([
    ["empty", ""],
    ["only a dot", "."],
    ["a ticket token", "a".repeat(64)],
    ["no signature", `${body}.`],
    ["no payload", `.${signature}`],
    ["three segments", `${code}.${signature}`],
    ["padding", `${code}==`],
    ["surrounding whitespace", ` ${code}\n`],
    ["non-ASCII text", "zażółć.gęślą"],
    ["too long", `${"a".repeat(QR_CODE_MAX_LENGTH)}.${signature}`],
  ])("rejects malformed input: %s", (_name, value) => {
    expect(check(value)).toEqual(INVALID);
  });

  it("expires exactly at exp", () => {
    const exp = payload.exp * 1000;
    expect(check(code, payload.eventUuid, new Date(exp - 1)).valid).toBe(true);
    expect(check(code, payload.eventUuid, new Date(exp))).toEqual({
      valid: false,
      reason: "EXPIRED",
    });
  });
});
