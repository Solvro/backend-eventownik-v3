import { createPublicKey, sign, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";

export const QR_CODE_VERSION = 1;

export const QR_CODE_MAX_LENGTH = 512;

export interface QrPayload {
  v: typeof QR_CODE_VERSION;
  participantUuid: string;
  eventUuid: string;
  iat: number;
  exp: number;
}

export type QrVerificationResult =
  | { valid: true; payload: QrPayload }
  | { valid: false; reason: "INVALID" | "EXPIRED" };

const INVALID: QrVerificationResult = { valid: false, reason: "INVALID" };

export function toUnixSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

export function exportPublicKey(publicKey: KeyObject): string {
  const { x } = publicKey.export({ format: "jwk" });
  if (x === undefined) {
    throw new Error("Expected an Ed25519 public key");
  }
  return x;
}

export function signQrCode(payload: QrPayload, privateKey: KeyObject): string {
  const { v, participantUuid, eventUuid, iat, exp } = payload;
  const body = Buffer.from(
    JSON.stringify({ v, participantUuid, eventUuid, iat, exp }),
  ).toString("base64url");
  const signature = sign(null, Buffer.from(body), privateKey);
  return `${body}.${signature.toString("base64url")}`;
}

// Node decodes non-canonical base64url too, so an altered code could still verify.
function decodeBase64Url(value: string): Buffer | null {
  const decoded = Buffer.from(value, "base64url");
  return decoded.toString("base64url") === value ? decoded : null;
}

function isQrPayload(value: unknown): value is QrPayload {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const payload = value as Record<string, unknown>;
  return (
    payload.v === QR_CODE_VERSION &&
    typeof payload.participantUuid === "string" &&
    typeof payload.eventUuid === "string" &&
    Number.isSafeInteger(payload.iat) &&
    Number.isSafeInteger(payload.exp)
  );
}

export function verifyQrCode(
  code: string,
  publicKey: string,
  eventUuid: string,
  now: Date = new Date(),
): QrVerificationResult {
  if (code.length > QR_CODE_MAX_LENGTH) {
    return INVALID;
  }
  const segments = code.split(".");
  if (segments.length !== 2) {
    return INVALID;
  }
  const [body, encodedSignature] = segments;
  const json = decodeBase64Url(body);
  const signature = decodeBase64Url(encodedSignature);
  if (json === null || signature === null) {
    return INVALID;
  }

  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: publicKey },
    format: "jwk",
  });
  if (!verify(null, Buffer.from(body), key, signature)) {
    return INVALID;
  }

  const payload: unknown = JSON.parse(json.toString("utf8"));
  if (!isQrPayload(payload) || payload.eventUuid !== eventUuid) {
    return INVALID;
  }
  if (toUnixSeconds(now) >= payload.exp) {
    return { valid: false, reason: "EXPIRED" };
  }
  return { valid: true, payload };
}
