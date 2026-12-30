import { createHash, randomBytes } from "node:crypto";

export function generateToken(): { token: string; hashedToken: string } {
  const token = randomBytes(32).toString("hex");
  return { token, hashedToken: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
