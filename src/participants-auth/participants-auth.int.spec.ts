import { JwtAuthGuard } from "src/auth/jwt-auth.guard";
import { JwtStrategy } from "src/auth/jwt.strategy";
import { PrismaModule } from "src/prisma/prisma.module";
import { PrismaService } from "src/prisma/prisma.service";
import request from "supertest";
import type { App } from "supertest/types";

import type { INestApplication } from "@nestjs/common";
import {
  Controller,
  Get,
  Global,
  Module,
  UseGuards,
  ValidationPipe,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";

import { CurrentParticipant } from "./current-participant.decorator";
import { ParticipantEventAccess } from "./participant-event-access.decorator";
import type { EventParticipant } from "./participant-event.guard";
import type { ParticipantLoginCodeEmailJobData } from "./participants-auth-email.service";
import { ParticipantsAuthEmailService } from "./participants-auth-email.service";
import { ParticipantsAuthController } from "./participants-auth.controller";
import { ParticipantsAuthService } from "./participants-auth.service";
import { ParticipantsJwtStrategy } from "./participants-jwt.strategy";

const ORGANIZER_JWT_SECRET = "participants-auth-int-organizer-secret";
const PARTICIPANT_JWT_SECRET = "participants-auth-int-participant-secret";

const CONFIG: Record<string, string | number> = {
  JWT_SECRET: ORGANIZER_JWT_SECRET,
  OTP_SECRET: "participants-auth-int-otp-secret",
  PARTICIPANT_JWT_SECRET,
  PARTICIPANT_REFRESH_TOKEN_TTL_DAYS: 90,
};

const DAY_MS = 24 * 60 * 60 * 1000;

@Global()
@Module({
  providers: [
    {
      provide: ConfigService,
      useValue: {
        getOrThrow: (key: string) => CONFIG[key],
        get: (key: string) => CONFIG[key],
      },
    },
  ],
  exports: [ConfigService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
class FakeInfrastructureModule {}

@Controller("app/:eventId")
class AppProbeController {
  @Get("ping")
  @ParticipantEventAccess()
  ping(@CurrentParticipant() participant: EventParticipant) {
    return participant;
  }
}

@Controller("organizer-probe")
class OrganizerProbeController {
  @Get()
  @UseGuards(JwtAuthGuard)
  ping() {
    return { ok: true };
  }
}

function wrongCode(code: string): string {
  return code === "000000" ? "111111" : "000000";
}

const unique = () =>
  `${String(Date.now())}-${Math.random().toString(36).slice(2)}`;

describe("Participants auth over HTTP (integration)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const sentEmails: ParticipantLoginCodeEmailJobData[] = [];

  const createdEventUuids: string[] = [];
  const createdAdminUuids: string[] = [];
  const usedEmails: string[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeInfrastructureModule,
        PrismaModule,
        PassportModule,
        JwtModule.register({
          secret: PARTICIPANT_JWT_SECRET,
          signOptions: {
            expiresIn: "60m",
            issuer: "eventownik",
            audience: "participant-app",
          },
        }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }]),
      ],
      controllers: [
        ParticipantsAuthController,
        AppProbeController,
        OrganizerProbeController,
      ],
      providers: [
        ParticipantsAuthService,
        ParticipantsJwtStrategy,
        JwtStrategy,
        {
          provide: ParticipantsAuthEmailService,
          useValue: {
            enqueueLoginCodeEmail: jest.fn(
              (data: ParticipantLoginCodeEmailJobData) => {
                sentEmails.push(data);
              },
            ),
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        forbidUnknownValues: true,
        whitelist: true,
      }),
    );
    // Without a listening server supertest starts one per request and closes it
    // when that request ends, which resets the other parallel requests.
    await app.listen(0);

    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.participantLoginCode.deleteMany({
      where: { email: { in: usedEmails } },
    });
    await prisma.participantAccount.deleteMany({
      where: { email: { in: usedEmails } },
    });
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await prisma.admin.deleteMany({
      where: { uuid: { in: createdAdminUuids } },
    });
    await app.close();
    await prisma.$disconnect();
  });

  function newEmail(): string {
    const email = `participants-auth-${unique()}@example.com`;
    usedEmails.push(email);
    return email;
  }

  async function createEvent(): Promise<string> {
    const event = await prisma.event.create({
      data: {
        name: "Participants Auth Fest",
        slug: `participants-auth-${unique()}`,
        startDate: new Date("2027-07-01"),
        endDate: new Date("2027-07-10"),
      },
    });
    createdEventUuids.push(event.uuid);
    return event.uuid;
  }

  async function createParticipant(eventUuid: string, email: string) {
    return prisma.participant.create({ data: { eventUuid, email } });
  }

  function requestCode(email: string) {
    return request(app.getHttpServer())
      .post("/participants-auth/request-code")
      .send({ email });
  }

  function verifyCode(email: string, code: string) {
    return request(app.getHttpServer())
      .post("/participants-auth/verify-code")
      .send({ email, code });
  }

  function lastCodeSentTo(email: string): string {
    const sent = sentEmails.findLast((data) => data.to === email);
    if (sent === undefined) {
      throw new Error(`No login code sent to ${email}`);
    }
    return sent.code;
  }

  async function login(email: string) {
    await requestCode(email).expect(200);
    const response = await verifyCode(email, lastCodeSentTo(email)).expect(200);
    return response.body as { access_token: string; refresh_token: string };
  }

  async function registeredLogin() {
    const eventUuid = await createEvent();
    const email = newEmail();
    const participant = await createParticipant(eventUuid, email);
    const tokens = await login(email);
    return { eventUuid, email, participant, tokens };
  }

  function ping(eventUuid: string, accessToken?: string) {
    const call = request(app.getHttpServer()).get(`/app/${eventUuid}/ping`);
    return accessToken === undefined
      ? call
      : call.set("Authorization", `Bearer ${accessToken}`);
  }

  function refresh(refreshToken: string) {
    return request(app.getHttpServer())
      .post("/participants-auth/refresh")
      .send({ refresh_token: refreshToken });
  }

  function logout(refreshToken: string) {
    return request(app.getHttpServer())
      .post("/participants-auth/logout")
      .send({ refresh_token: refreshToken });
  }

  describe("request-code", () => {
    it("answers the same for unknown emails and sends nothing", async () => {
      const email = newEmail();

      const response = await requestCode(email).expect(200);

      expect(response.body).toEqual({
        message: "If this email is registered, a login code has been sent.",
      });
      expect(sentEmails.some((data) => data.to === email)).toBe(false);
      await expect(
        prisma.participantLoginCode.findUnique({ where: { email } }),
      ).resolves.toBeNull();
    });

    it("sends a 6-digit code to a registered email given in any case and spacing", async () => {
      const eventUuid = await createEvent();
      const email = newEmail();
      await createParticipant(eventUuid, email);

      await requestCode(`  ${email.toUpperCase()} `).expect(200);

      expect(lastCodeSentTo(email)).toMatch(/^\d{6}$/);
    });

    it("stores only an HMAC of the code", async () => {
      const eventUuid = await createEvent();
      const email = newEmail();
      await createParticipant(eventUuid, email);

      await requestCode(email).expect(200);

      const stored = await prisma.participantLoginCode.findUniqueOrThrow({
        where: { email },
      });
      expect(stored.codeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored.codeHash).not.toContain(lastCodeSentTo(email));
    });

    it("rejects the 4th request for the same email within 15 minutes", async () => {
      const email = newEmail();

      await requestCode(email).expect(200);
      await requestCode(email.toUpperCase()).expect(200);
      await requestCode(email).expect(200);
      await requestCode(email).expect(429);
    });
  });

  describe("verify-code", () => {
    it("logs in and creates one account shared by all events", async () => {
      const firstEvent = await createEvent();
      const secondEvent = await createEvent();
      const email = newEmail();
      await createParticipant(firstEvent, email);
      await createParticipant(secondEvent, email);

      const firstLogin = await login(email);
      const secondLogin = await login(email);

      expect(firstLogin.access_token).toEqual(expect.any(String));
      expect(firstLogin.refresh_token).not.toBe(secondLogin.refresh_token);
      const accounts = await prisma.participantAccount.findMany({
        where: { email },
        include: { refreshTokens: true },
      });
      expect(accounts).toHaveLength(1);
      expect(accounts[0].refreshTokens).toHaveLength(2);
      await ping(firstEvent, secondLogin.access_token).expect(200);
      await ping(secondEvent, secondLogin.access_token).expect(200);
    });

    it("accepts a code only once", async () => {
      const eventUuid = await createEvent();
      const email = newEmail();
      await createParticipant(eventUuid, email);
      await requestCode(email).expect(200);
      const code = lastCodeSentTo(email);

      await verifyCode(email, code).expect(200);
      await verifyCode(email, code).expect(401);
    });

    it("invalidates the previous code when a new one is requested", async () => {
      const eventUuid = await createEvent();
      const email = newEmail();
      await createParticipant(eventUuid, email);
      await requestCode(email).expect(200);
      const firstCode = lastCodeSentTo(email);
      await requestCode(email).expect(200);
      const secondCode = lastCodeSentTo(email);

      if (firstCode !== secondCode) {
        await verifyCode(email, firstCode).expect(401);
      }
      await verifyCode(email, secondCode).expect(200);
    });

    it("rejects an expired code", async () => {
      const eventUuid = await createEvent();
      const email = newEmail();
      await createParticipant(eventUuid, email);
      await requestCode(email).expect(200);
      await prisma.participantLoginCode.update({
        where: { email },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      await verifyCode(email, lastCodeSentTo(email)).expect(401);
    });

    it("burns the code after 5 attempts, also when they run in parallel", async () => {
      const eventUuid = await createEvent();
      const email = newEmail();
      await createParticipant(eventUuid, email);
      await requestCode(email).expect(200);
      const code = lastCodeSentTo(email);

      const responses = await Promise.all(
        Array.from({ length: 8 }, () => verifyCode(email, wrongCode(code))),
      );

      expect(responses.every((response) => response.status === 401)).toBe(true);
      const stored = await prisma.participantLoginCode.findUniqueOrThrow({
        where: { email },
      });
      expect(stored.attempts).toBe(5);
      await verifyCode(email, code).expect(401);
    });

    it("rejects the 16th attempt for the same email within a day", async () => {
      const email = newEmail();

      for (let attempt = 0; attempt < 15; attempt++) {
        await verifyCode(email, "123456").expect(401);
      }
      await verifyCode(email, "123456").expect(429);
    });

    it("rejects a code that is not 6 digits", async () => {
      await verifyCode(newEmail(), "12a456").expect(400);
    });
  });

  describe("refresh", () => {
    it("returns a working access token and the same refresh token, and extends the session", async () => {
      const { eventUuid, email, tokens } = await registeredLogin();
      const tokenRow = await prisma.participantRefreshToken.findFirstOrThrow({
        where: { account: { email } },
      });
      await prisma.participantRefreshToken.update({
        where: { uuid: tokenRow.uuid },
        data: { expiresAt: new Date(Date.now() + DAY_MS) },
      });

      const first = await refresh(tokens.refresh_token).expect(200);
      const retried = await refresh(tokens.refresh_token).expect(200);

      const firstBody = first.body as typeof tokens;
      const retriedBody = retried.body as typeof tokens;
      expect(firstBody.refresh_token).toBe(tokens.refresh_token);
      expect(retriedBody.refresh_token).toBe(tokens.refresh_token);
      await ping(eventUuid, retriedBody.access_token).expect(200);
      const extended = await prisma.participantRefreshToken.findUniqueOrThrow({
        where: { uuid: tokenRow.uuid },
      });
      expect(extended.expiresAt.getTime()).toBeGreaterThan(
        Date.now() + 89 * DAY_MS,
      );
    });

    it("rejects an expired refresh token", async () => {
      const { email, tokens } = await registeredLogin();
      await prisma.participantRefreshToken.updateMany({
        where: { account: { email } },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      await refresh(tokens.refresh_token).expect(401);
    });

    it("rejects an unknown refresh token", async () => {
      await refresh("not-a-real-token").expect(401);
    });
  });

  describe("logout", () => {
    it("ends only the session of this device", async () => {
      const { eventUuid, email, tokens: firstDevice } = await registeredLogin();
      const secondDevice = await login(email);

      await logout(firstDevice.refresh_token).expect(204);

      await ping(eventUuid, firstDevice.access_token).expect(401);
      await refresh(firstDevice.refresh_token).expect(401);
      await ping(eventUuid, secondDevice.access_token).expect(200);
      await refresh(secondDevice.refresh_token).expect(200);
    });

    it("succeeds for an unknown or already used refresh token", async () => {
      await logout("not-a-real-token").expect(204);
    });
  });

  describe("event access", () => {
    it("lets in a participant of the event and exposes the participant", async () => {
      const { eventUuid, participant, tokens } = await registeredLogin();

      const response = await ping(eventUuid, tokens.access_token).expect(200);

      expect(response.body).toEqual({ uuid: participant.uuid, eventUuid });
    });

    it("rejects requests without a token", async () => {
      const { eventUuid } = await registeredLogin();

      await ping(eventUuid).expect(401);
    });

    it("forbids an event the participant is not registered in", async () => {
      const { tokens } = await registeredLogin();
      const otherEvent = await createEvent();

      const response = await ping(otherEvent, tokens.access_token).expect(403);

      expect((response.body as { message: string }).message).toBe(
        "You are not a participant of this event",
      );
    });

    it("forbids an event id that is not a UUID", async () => {
      const { tokens } = await registeredLogin();

      await ping("not-a-uuid", tokens.access_token).expect(403);
    });

    it("forbids access right after the participant is removed", async () => {
      const { eventUuid, participant, tokens } = await registeredLogin();

      await prisma.participant.delete({ where: { uuid: participant.uuid } });

      await ping(eventUuid, tokens.access_token).expect(403);
    });

    it("forbids access right after the participant email changes", async () => {
      const { eventUuid, participant, tokens } = await registeredLogin();

      await prisma.participant.update({
        where: { uuid: participant.uuid },
        data: { email: newEmail() },
      });

      await ping(eventUuid, tokens.access_token).expect(403);
    });
  });

  describe("token separation", () => {
    it("rejects a participant token on organizer endpoints", async () => {
      const { tokens } = await registeredLogin();

      await request(app.getHttpServer())
        .get("/organizer-probe")
        .set("Authorization", `Bearer ${tokens.access_token}`)
        .expect(401);
    });

    it("rejects an organizer token on participant endpoints", async () => {
      const { eventUuid } = await registeredLogin();
      const admin = await prisma.admin.create({
        data: {
          firstName: "Test",
          lastName: "Organizer",
          password: "x",
          type: "organizer",
          email: newEmail(),
        },
      });
      createdAdminUuids.push(admin.uuid);
      const organizerToken = new JwtService({
        secret: ORGANIZER_JWT_SECRET,
      }).sign({ sub: admin.uuid, email: admin.email });

      await request(app.getHttpServer())
        .get("/organizer-probe")
        .set("Authorization", `Bearer ${organizerToken}`)
        .expect(200);
      await ping(eventUuid, organizerToken).expect(401);
    });
  });
});
