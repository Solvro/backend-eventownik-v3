import { JwtStrategy } from "src/auth/jwt.strategy";
import { LogTrigger, PermissionType } from "src/generated/prisma/client";
import { PrismaModule } from "src/prisma/prisma.module";
import { PrismaService } from "src/prisma/prisma.service";
import request from "supertest";
import type { App } from "supertest/types";

import type { INestApplication } from "@nestjs/common";
import { Global, Module, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";

import { AuditLogModule } from "./audit-log.module";

const JWT_SECRET = "audit-log-http-int-secret";

@Global()
@Module({
  providers: [
    {
      provide: ConfigService,
      useValue: {
        getOrThrow: (key: string) =>
          key === "JWT_SECRET" ? JWT_SECRET : undefined,
        get: (key: string) => (key === "JWT_SECRET" ? JWT_SECRET : undefined),
      },
    },
  ],
  exports: [ConfigService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
class FakeInfrastructureModule {}

const unique = () =>
  `${String(Date.now())}-${Math.random().toString(36).slice(2)}`;

const actionsOf = (response: { body: unknown }) =>
  (response.body as { data: { action: string }[] }).data.map(
    (entry) => entry.action,
  );

describe("Audit log over HTTP (integration)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let jwt: JwtService;

  const createdEventUuids: string[] = [];
  const createdAdminUuids: string[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeInfrastructureModule,
        PrismaModule,
        PassportModule,
        JwtModule.register({ secret: JWT_SECRET }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }]),
        AuditLogModule,
      ],
      providers: [JwtStrategy],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        forbidUnknownValues: true,
        whitelist: true,
      }),
    );
    await app.init();

    prisma = moduleRef.get(PrismaService);
    jwt = moduleRef.get(JwtService);
  });

  afterAll(async () => {
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await prisma.admin.deleteMany({
      where: { uuid: { in: createdAdminUuids } },
    });
    await app.close();
    await prisma.$disconnect();
  });

  async function createEvent() {
    const event = await prisma.event.create({
      data: {
        name: "HTTP Audit Fest",
        slug: `audit-http-${unique()}`,
        startDate: new Date("2026-06-01"),
        endDate: new Date("2026-06-02"),
      },
    });
    createdEventUuids.push(event.uuid);
    return event;
  }

  async function createAdminToken(
    permissions: { eventUuid: string; permission: PermissionType }[],
  ) {
    const admin = await prisma.admin.create({
      data: {
        firstName: "Test",
        lastName: "Admin",
        password: "x",
        type: "organizer",
        email: `audit-http-${unique()}@example.com`,
        permissions: { create: permissions },
      },
    });
    createdAdminUuids.push(admin.uuid);
    return `Bearer ${jwt.sign({ sub: admin.uuid, email: admin.email })}`;
  }

  async function seedEntries(eventUuid: string, actions: string[]) {
    await prisma.auditLog.createMany({
      data: actions.map((action) => ({
        eventUuid,
        action,
        actorType: LogTrigger.SYSTEM,
        entityType: "event",
      })),
    });
  }

  it("rejects requests without a token with 401", async () => {
    const event = await createEvent();

    await request(app.getHttpServer())
      .get(`/events/${event.uuid}/audit-logs`)
      .expect(401);
  });

  it("rejects MANAGE_ALL granted on another event with 403", async () => {
    const event = await createEvent();
    const other = await createEvent();
    const bearer = await createAdminToken([
      { eventUuid: other.uuid, permission: PermissionType.MANAGE_ALL },
    ]);

    await request(app.getHttpServer())
      .get(`/events/${event.uuid}/audit-logs`)
      .set("Authorization", bearer)
      .expect(403);
  });

  it("rejects an organizer without MANAGE_ALL with 403", async () => {
    const event = await createEvent();
    const bearer = await createAdminToken([
      { eventUuid: event.uuid, permission: PermissionType.MANAGE_TICKET },
    ]);

    await request(app.getHttpServer())
      .get(`/events/${event.uuid}/audit-logs`)
      .set("Authorization", bearer)
      .expect(403);
  });

  it("lists the entries of the event for MANAGE_ALL", async () => {
    const event = await createEvent();
    await seedEntries(event.uuid, ["event.created"]);
    const bearer = await createAdminToken([
      { eventUuid: event.uuid, permission: PermissionType.MANAGE_ALL },
    ]);

    const response = await request(app.getHttpServer())
      .get(`/events/${event.uuid}/audit-logs`)
      .set("Authorization", bearer)
      .expect(200);

    expect(actionsOf(response)).toEqual(["event.created"]);
  });

  it("accepts repeated and comma separated action filters", async () => {
    const event = await createEvent();
    await seedEntries(event.uuid, ["a.one", "b.two", "c.three", "d.four"]);
    const bearer = await createAdminToken([
      { eventUuid: event.uuid, permission: PermissionType.MANAGE_ALL },
    ]);

    const response = await request(app.getHttpServer())
      .get(`/events/${event.uuid}/audit-logs?action=a.one,b.two&action=c.three`)
      .set("Authorization", bearer)
      .expect(200);

    expect(actionsOf(response).toSorted()).toEqual([
      "a.one",
      "b.two",
      "c.three",
    ]);
  });

  it("ignores an empty action filter", async () => {
    const event = await createEvent();
    await seedEntries(event.uuid, ["a.one", "b.two"]);
    const bearer = await createAdminToken([
      { eventUuid: event.uuid, permission: PermissionType.MANAGE_ALL },
    ]);

    const response = await request(app.getHttpServer())
      .get(`/events/${event.uuid}/audit-logs?action=`)
      .set("Authorization", bearer)
      .expect(200);

    expect(actionsOf(response)).toHaveLength(2);
  });

  it("rejects an invalid actor filter with 400", async () => {
    const event = await createEvent();
    const bearer = await createAdminToken([
      { eventUuid: event.uuid, permission: PermissionType.MANAGE_ALL },
    ]);

    await request(app.getHttpServer())
      .get(`/events/${event.uuid}/audit-logs?actorUuid=not-a-uuid`)
      .set("Authorization", bearer)
      .expect(400);
  });
});
