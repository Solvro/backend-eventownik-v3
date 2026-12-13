import { JwtStrategy } from "src/auth/jwt.strategy";
import { PermissionType } from "src/generated/prisma/client";
import { PrismaModule } from "src/prisma/prisma.module";
import { PrismaService } from "src/prisma/prisma.service";
import { StorageService } from "src/storage/storage.service";
import request from "supertest";
import type { App } from "supertest/types";

import type { INestApplication } from "@nestjs/common";
import { Global, Module, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";

import { EventsModule } from "./events.module";

const JWT_SECRET = "events-http-int-secret";

const CONFIG: Record<string, string> = {
  JWT_SECRET,
  S3_BUCKET_EVENTS: "events",
  API_PUBLIC_URL: "https://api.test",
};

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
    { provide: StorageService, useValue: {} },
  ],
  exports: [ConfigService, StorageService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
class FakeInfrastructureModule {}

const unique = () =>
  `${String(Date.now())}-${Math.random().toString(36).slice(2)}`;

describe("Events over HTTP (integration)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let jwt: JwtService;

  const usedSlugs: string[] = [];
  const createdAdminUuids: string[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeInfrastructureModule,
        PrismaModule,
        PassportModule,
        JwtModule.register({ secret: JWT_SECRET }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }]),
        EventsModule,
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
    await prisma.event.deleteMany({ where: { slug: { in: usedSlugs } } });
    await prisma.admin.deleteMany({
      where: { uuid: { in: createdAdminUuids } },
    });
    await app.close();
    await prisma.$disconnect();
  });

  function newSlug() {
    const slug = `events-http-${unique()}`;
    usedSlugs.push(slug);
    return slug;
  }

  async function createAdmin() {
    const admin = await prisma.admin.create({
      data: {
        firstName: "Test",
        lastName: "Admin",
        password: "x",
        type: "organizer",
        email: `events-http-${unique()}@example.com`,
      },
    });
    createdAdminUuids.push(admin.uuid);
    return {
      uuid: admin.uuid,
      bearer: `Bearer ${jwt.sign({ sub: admin.uuid, email: admin.email })}`,
    };
  }

  async function createManagedEvent(participantsLimit: number) {
    const admin = await createAdmin();
    const event = await prisma.event.create({
      data: {
        name: "HTTP Events Fest",
        slug: newSlug(),
        startDate: new Date("2026-06-01"),
        endDate: new Date("2026-06-02"),
        participantsLimit,
        adminPermissions: {
          create: {
            adminUuid: admin.uuid,
            permission: PermissionType.MANAGE_ALL,
          },
        },
      },
    });
    return { uuid: event.uuid, bearer: admin.bearer };
  }

  async function postEvent(slug: string, extra: object) {
    const { bearer } = await createAdmin();
    return request(app.getHttpServer())
      .post("/events")
      .set("Authorization", bearer)
      .send({
        name: "HTTP Events Fest",
        slug,
        startDate: "2026-06-01",
        endDate: "2026-06-02",
        isPublic: false,
        ...extra,
      });
  }

  async function patchEvent(
    event: { uuid: string; bearer: string },
    body: object,
  ) {
    return request(app.getHttpServer())
      .patch(`/events/${event.uuid}`)
      .set("Authorization", event.bearer)
      .send(body);
  }

  const storedLimit = async (where: { uuid: string } | { slug: string }) =>
    prisma.event.findUnique({
      where,
      select: { participantsLimit: true },
    });

  const invalidLimits = [99_999_999_999, 1_000_001, 1.5, 0, -5];

  it.each(invalidLimits)(
    "rejects creating an event with participantsLimit %p with 400",
    async (participantsLimit) => {
      const slug = newSlug();

      const response = await postEvent(slug, { participantsLimit });

      expect(response.status).toBe(400);
      await expect(storedLimit({ slug })).resolves.toBeNull();
    },
  );

  it.each(invalidLimits)(
    "rejects updating an event with participantsLimit %p with 400",
    async (participantsLimit) => {
      const event = await createManagedEvent(100);

      const response = await patchEvent(event, { participantsLimit });

      expect(response.status).toBe(400);
      await expect(storedLimit({ uuid: event.uuid })).resolves.toEqual({
        participantsLimit: 100,
      });
    },
  );

  it.each([
    { label: "1", body: { participantsLimit: 1 }, stored: 1 },
    {
      label: "1000000",
      body: { participantsLimit: 1_000_000 },
      stored: 1_000_000,
    },
    { label: "null", body: { participantsLimit: null }, stored: null },
    { label: "omitted", body: {}, stored: null },
  ])(
    "creates an event with participantsLimit $label",
    async ({ body, stored }) => {
      const slug = newSlug();

      const response = await postEvent(slug, body);

      expect(response.status).toBe(201);
      await expect(storedLimit({ slug })).resolves.toEqual({
        participantsLimit: stored,
      });
    },
  );

  it.each([
    { label: "1", body: { participantsLimit: 1 }, stored: 1 },
    {
      label: "1000000",
      body: { participantsLimit: 1_000_000 },
      stored: 1_000_000,
    },
    { label: "null", body: { participantsLimit: null }, stored: null },
    { label: "omitted", body: { name: "Renamed Fest" }, stored: 100 },
  ])(
    "updates an event with participantsLimit $label",
    async ({ body, stored }) => {
      const event = await createManagedEvent(100);

      const response = await patchEvent(event, body);

      expect(response.status).toBe(200);
      await expect(storedLimit({ uuid: event.uuid })).resolves.toEqual({
        participantsLimit: stored,
      });
    },
  );

  it.each(["EventCreateDto", "EventUpdateDto"])(
    "documents the participantsLimit range on %s",
    (dto) => {
      const document = SwaggerModule.createDocument(
        app,
        new DocumentBuilder().build(),
      );

      expect(document.components?.schemas?.[dto]).toMatchObject({
        properties: {
          participantsLimit: {
            type: "integer",
            minimum: 1,
            maximum: 1_000_000,
            nullable: true,
          },
        },
      });
    },
  );
});
