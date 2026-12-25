import { normalizeEmail } from "src/common/utils/normalize-email";

import { Injectable } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const LOGIN_CODE_REQUESTS_PER_EMAIL = {
  limit: 3,
  ttl: 15 * MINUTE_MS,
};
export const CODE_VERIFICATIONS_PER_EMAIL = { limit: 15, ttl: 24 * HOUR_MS };
const REQUESTS_PER_IP = { limit: 300, ttl: HOUR_MS };

function trackByEmail(request: Record<string, unknown>): string {
  const body = request.body as { email?: unknown } | undefined;
  return typeof body?.email === "string"
    ? normalizeEmail(body.email)
    : String(request.ip);
}

@Injectable()
export class ParticipantsAuthThrottlerGuard extends ThrottlerGuard {
  override async onModuleInit(): Promise<void> {
    await super.onModuleInit();
    this.throttlers = [
      {
        name: "email",
        ...LOGIN_CODE_REQUESTS_PER_EMAIL,
        getTracker: trackByEmail,
      },
      { name: "ip", ...REQUESTS_PER_IP },
    ];
  }
}
