import { JwtStrategy } from "src/auth/jwt.strategy";
import { AttributeType, PermissionType } from "src/generated/prisma/enums";
import { PrismaModule } from "src/prisma/prisma.module";
import { PrismaService } from "src/prisma/prisma.service";
import { StorageService } from "src/storage/storage.service";
import request from "supertest";
import type { App } from "supertest/types";

import type { INestApplication } from "@nestjs/common";
import { Global, Module, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";

import { BlocksModule } from "./blocks.module";

const JWT_SECRET = "blocks-http-int-secret";
const CONFIG: Record<string, string> = { JWT_SECRET };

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
    { provide: EventEmitter2, useValue: { emit: jest.fn() } },
  ],
  exports: [ConfigService, StorageService, EventEmitter2],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
class FakeInfrastructureModule {}

interface BlockTreeBody {
  uuid: string;
  capacity: number | null;
  blockParticipantCount: number;
  children: BlockTreeBody[];
}

interface ParticipantsPageBody {
  data: Record<string, unknown>[];
  meta: Record<string, unknown>;
}

const unique = () =>
  `${String(Date.now())}-${Math.random().toString(36).slice(2)}`;

describe("Blocks over HTTP (integration)", () => {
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
        BlocksModule,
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

  async function createFixture() {
    const event = await prisma.event.create({
      data: {
        name: "HTTP Blocks Fest",
        slug: `blocks-http-${unique()}`,
        startDate: new Date("2026-06-01"),
        endDate: new Date("2026-06-02"),
      },
    });
    createdEventUuids.push(event.uuid);
    const attribute = await prisma.attribute.create({
      data: {
        eventUuid: event.uuid,
        type: AttributeType.block,
        name: "Workshops",
        order: 1,
      },
    });
    const root = await prisma.block.create({
      data: {
        name: "Root",
        attributeUuid: attribute.uuid,
        isRootBlock: true,
        order: 0,
      },
    });
    const child = await prisma.block.create({
      data: {
        name: "Workshop A",
        attributeUuid: attribute.uuid,
        parentUuid: root.uuid,
        capacity: null,
        order: 1,
      },
    });
    const participant = await prisma.participant.create({
      data: {
        email: `alice-${unique()}@example.com`,
        eventUuid: event.uuid,
        attributes: {
          create: [{ attributeUuid: attribute.uuid, value: [child.uuid] }],
        },
      },
    });
    return {
      event,
      attribute,
      root,
      child,
      participant,
      base: `/events/${event.uuid}/attributes/${attribute.uuid}/blocks`,
    };
  }

  async function createAdminToken(
    permissions: { eventUuid: string; permission: PermissionType }[],
    type: "organizer" | "superadmin" = "organizer",
  ) {
    const admin = await prisma.admin.create({
      data: {
        firstName: "Test",
        lastName: "Admin",
        password: "x",
        type,
        email: `blocks-http-${unique()}@example.com`,
        permissions: { create: permissions },
      },
    });
    createdAdminUuids.push(admin.uuid);
    return `Bearer ${jwt.sign({ sub: admin.uuid, email: admin.email })}`;
  }

  it("rejects unauthenticated requests with 401", async () => {
    const { base, child } = await createFixture();
    await request(app.getHttpServer()).get(base).expect(401);
    await request(app.getHttpServer())
      .get(`${base}/${child.uuid}/participants`)
      .expect(401);
  });

  it("allows MANAGE_EVENT, MANAGE_PARTICIPANT, MANAGE_ALL and superadmin to read block trees with counts", async () => {
    const { event, root, child, base } = await createFixture();
    const tokens = await Promise.all([
      createAdminToken([
        { eventUuid: event.uuid, permission: PermissionType.MANAGE_EVENT },
      ]),
      createAdminToken([
        {
          eventUuid: event.uuid,
          permission: PermissionType.MANAGE_PARTICIPANT,
        },
      ]),
      createAdminToken([
        { eventUuid: event.uuid, permission: PermissionType.MANAGE_ALL },
      ]),
      createAdminToken([], "superadmin"),
    ]);

    for (const bearer of tokens) {
      const response = await request(app.getHttpServer())
        .get(base)
        .set("Authorization", bearer)
        .expect(200);
      const tree = response.body as BlockTreeBody;
      expect(tree).toMatchObject({
        uuid: root.uuid,
        capacity: null,
        blockParticipantCount: 1,
      });
      expect(tree.children[0]).toMatchObject({
        uuid: child.uuid,
        capacity: null,
        blockParticipantCount: 1,
      });
    }

    await request(app.getHttpServer())
      .get(`${base}/${child.uuid}`)
      .set("Authorization", tokens[1])
      .expect(200);
  });

  it("forbids unauthorized organizers from reading block trees", async () => {
    const { event, base } = await createFixture();
    const other = await createFixture();
    const manageEmail = await createAdminToken([
      { eventUuid: event.uuid, permission: PermissionType.MANAGE_EMAIL },
    ]);
    const otherEventAll = await createAdminToken([
      { eventUuid: other.event.uuid, permission: PermissionType.MANAGE_ALL },
    ]);

    await request(app.getHttpServer())
      .get(base)
      .set("Authorization", manageEmail)
      .expect(403);
    await request(app.getHttpServer())
      .get(base)
      .set("Authorization", otherEventAll)
      .expect(403);
  });

  it("serves paginated block participants to MANAGE_PARTICIPANT, MANAGE_ALL and superadmin", async () => {
    const { event, child, participant, base } = await createFixture();
    const tokens = await Promise.all([
      createAdminToken([
        {
          eventUuid: event.uuid,
          permission: PermissionType.MANAGE_PARTICIPANT,
        },
      ]),
      createAdminToken([
        { eventUuid: event.uuid, permission: PermissionType.MANAGE_ALL },
      ]),
      createAdminToken([], "superadmin"),
    ]);

    for (const bearer of tokens) {
      const response = await request(app.getHttpServer())
        .get(`${base}/${child.uuid}/participants`)
        .set("Authorization", bearer)
        .expect(200);
      const page = response.body as ParticipantsPageBody;
      expect(page.data).toEqual([
        { uuid: participant.uuid, email: participant.email },
      ]);
      expect(Object.keys(page.data[0]).toSorted()).toEqual(["email", "uuid"]);
      expect(page.meta).toMatchObject({ itemCount: 1, page: 1 });
    }
  });

  it("forbids MANAGE_EVENT-only and cross-event MANAGE_PARTICIPANT from listing participants and keeps POST MANAGE_EVENT-only", async () => {
    const { event, root, child, base } = await createFixture();
    const other = await createFixture();
    const manageEvent = await createAdminToken([
      { eventUuid: event.uuid, permission: PermissionType.MANAGE_EVENT },
    ]);
    const manageParticipant = await createAdminToken([
      {
        eventUuid: event.uuid,
        permission: PermissionType.MANAGE_PARTICIPANT,
      },
    ]);
    const otherParticipant = await createAdminToken([
      {
        eventUuid: other.event.uuid,
        permission: PermissionType.MANAGE_PARTICIPANT,
      },
    ]);

    await request(app.getHttpServer())
      .get(`${base}/${child.uuid}/participants`)
      .set("Authorization", manageEvent)
      .expect(403);
    await request(app.getHttpServer())
      .get(`${base}/${child.uuid}/participants`)
      .set("Authorization", otherParticipant)
      .expect(403);
    await request(app.getHttpServer())
      .post(base)
      .set("Authorization", manageParticipant)
      .send({ name: "Blocked", parentUuid: root.uuid })
      .expect(403);
  });

  it("returns 404 for cross-attribute or cross-event blocks and 400 for invalid params or query", async () => {
    const { event, child, base } = await createFixture();
    const other = await createFixture();
    const otherAttribute = await prisma.attribute.create({
      data: {
        eventUuid: event.uuid,
        type: AttributeType.block,
        name: "Other",
        order: 2,
      },
    });
    const otherAttributeBlock = await prisma.block.create({
      data: { name: "Other Root", attributeUuid: otherAttribute.uuid },
    });
    const bearer = await createAdminToken([
      { eventUuid: event.uuid, permission: PermissionType.MANAGE_ALL },
      { eventUuid: other.event.uuid, permission: PermissionType.MANAGE_ALL },
    ]);

    await request(app.getHttpServer())
      .get(`${base}/${otherAttributeBlock.uuid}/participants`)
      .set("Authorization", bearer)
      .expect(404);
    await request(app.getHttpServer())
      .get(`${base}/${other.child.uuid}/participants`)
      .set("Authorization", bearer)
      .expect(404);
    await request(app.getHttpServer())
      .get(`${base}/not-a-uuid/participants`)
      .set("Authorization", bearer)
      .expect(400);
    await request(app.getHttpServer())
      .get(`${base}/${child.uuid}/participants?page=0`)
      .set("Authorization", bearer)
      .expect(400);
    await request(app.getHttpServer())
      .get(`${base}/${child.uuid}/participants?take=101`)
      .set("Authorization", bearer)
      .expect(400);
  });
});
