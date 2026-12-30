import { PrismaModule } from "src/prisma/prisma.module";
import { PrismaService } from "src/prisma/prisma.service";
import { StorageService } from "src/storage/storage.service";
import request from "supertest";
import type { App } from "supertest/types";

import type { INestApplication } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";

import { ParticipantsModule } from "./participants.module";

const configValues: Record<string, string> = {
  S3_BUCKET_FORMS: "forms",
};

@Global()
@Module({
  providers: [
    {
      provide: ConfigService,
      useValue: {
        getOrThrow: (key: string) => configValues[key],
        get: (key: string) => configValues[key],
      },
    },
    {
      provide: StorageService,
      useValue: {
        // eslint-disable-next-line @typescript-eslint/require-await
        getSignedUrl: async (bucket: string, key: string) =>
          `s3/${bucket}/${key}`,
      },
    },
  ],
  exports: [ConfigService, StorageService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
class FakeInfrastructureModule {}

const unique = () =>
  `${String(Date.now())}-${Math.random().toString(36).slice(2)}`;

describe("PublicParticipantsController over HTTP (integration)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const createdEventUuids: string[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeInfrastructureModule,
        PrismaModule,
        EventEmitterModule.forRoot(),
        ParticipantsModule,
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await app.close();
    await prisma.$disconnect();
  });

  async function createParticipantWithCompanion() {
    const event = await prisma.event.create({
      data: {
        name: "Public Participant HTTP",
        slug: `public-participant-http-${unique()}`,
        startDate: new Date("2026-06-01"),
        endDate: new Date("2026-06-02"),
      },
    });
    createdEventUuids.push(event.uuid);

    const participant = await prisma.participant.create({
      data: {
        email: `main-${unique()}@example.com`,
        eventUuid: event.uuid,
      },
    });
    const companion = await prisma.participant.create({
      data: {
        email: `companion-${unique()}@example.com`,
        eventUuid: event.uuid,
        companionOfUuid: participant.uuid,
      },
    });
    return { event, participant, companion };
  }

  it("returns the participant by editToken without exposing secret tokens", async () => {
    const { event, participant, companion } =
      await createParticipantWithCompanion();

    const response = await request(app.getHttpServer()).get(
      `/public/events/${event.slug}/participants/${participant.editToken}`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      uuid: participant.uuid,
      email: participant.email,
      companions: [{ uuid: companion.uuid, email: companion.email }],
    });
    const rawBody = JSON.stringify(response.body);
    expect(rawBody).not.toContain("editToken");
    expect(rawBody).not.toContain("ticketToken");
    expect(rawBody).not.toContain(participant.editToken);
    expect(rawBody).not.toContain(participant.ticketToken);
    expect(rawBody).not.toContain(companion.editToken);
    expect(rawBody).not.toContain(companion.ticketToken);
  });

  it("returns 404 for participant uuid, ticketToken, and wrong event slug", async () => {
    const { event, participant } = await createParticipantWithCompanion();

    for (const url of [
      `/public/events/${event.slug}/participants/${participant.uuid}`,
      `/public/events/${event.slug}/participants/${participant.ticketToken}`,
      `/public/events/wrong-slug/participants/${participant.editToken}`,
    ]) {
      const response = await request(app.getHttpServer()).get(url);
      expect(response.status).toBe(404);
    }
  });
});
