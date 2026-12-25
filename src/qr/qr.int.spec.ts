import { randomBytes, randomUUID, webcrypto } from "node:crypto";
import { PrismaService } from "src/prisma/prisma.service";

import { NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import type { TestingModule } from "@nestjs/testing";

import { QrService } from "./qr.service";

const DAY_MS = 24 * 60 * 60 * 1000;
const INVALID = { valid: false, reason: "INVALID" };

describe("QrService (integration)", () => {
  let service: QrService;
  let prisma: PrismaService;

  const createdEventUuids: string[] = [];
  const masterKey = randomBytes(32).toString("hex");

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QrService,
        PrismaService,
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: (key: string) => {
              if (key === "QR_KEY_ENCRYPTION_KEY") {
                return masterKey;
              }
              throw new Error(`Unexpected config key: ${key}`);
            },
          },
        },
      ],
    }).compile();

    service = module.get<QrService>(QrService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  afterAll(async () => {
    await prisma.event.deleteMany({
      where: { uuid: { in: createdEventUuids } },
    });
    await prisma.$disconnect();
  });

  async function createEvent(endDate = new Date(Date.now() + DAY_MS)) {
    const event = await prisma.event.create({
      data: {
        name: "QR test event",
        slug: `qr-${randomUUID()}`,
        startDate: new Date(endDate.getTime() - DAY_MS),
        endDate,
      },
    });
    createdEventUuids.push(event.uuid);
    return event;
  }

  async function createParticipant(eventUuid: string) {
    return prisma.participant.create({
      data: { email: `${randomUUID()}@test.local`, eventUuid },
    });
  }

  const countKeys = async (eventUuid: string) =>
    prisma.eventQrKey.count({ where: { eventUuid } });

  it("creates the key on first use and then reuses it", async () => {
    const event = await createEvent();
    const participant = await createParticipant(event.uuid);
    expect(await countKeys(event.uuid)).toBe(0);

    const publicKey = await service.getPublicKey(event.uuid);
    await service.issue(participant.uuid);

    expect(await service.getPublicKey(event.uuid)).toBe(publicKey);
    expect(await countKeys(event.uuid)).toBe(1);
  });

  it("creates one key for concurrent first uses", async () => {
    const event = await createEvent();
    const participant = await createParticipant(event.uuid);

    const [codes, keys] = await Promise.all([
      Promise.all(
        Array.from({ length: 5 }, async () => service.issue(participant.uuid)),
      ),
      Promise.all(
        Array.from({ length: 5 }, async () => service.getPublicKey(event.uuid)),
      ),
    ]);

    expect(new Set(keys).size).toBe(1);
    expect(await countKeys(event.uuid)).toBe(1);
    for (const { qr } of codes) {
      expect(await service.verify(event.uuid, qr)).toMatchObject({
        valid: true,
      });
    }
  });

  it("issues a code for the participant valid until 7 days after the event", async () => {
    const event = await createEvent(new Date("2099-01-01T10:00:00.000Z"));
    const participant = await createParticipant(event.uuid);

    const { qr, expiresAt } = await service.issue(participant.uuid);

    expect(expiresAt).toEqual(new Date("2099-01-08T10:00:00.000Z"));
    expect(await service.verify(event.uuid, qr)).toEqual({
      valid: true,
      payload: {
        v: 1,
        participantUuid: participant.uuid,
        eventUuid: event.uuid,
        iat: expect.any(Number) as number,
        exp: expiresAt.getTime() / 1000,
      },
    });
  });

  it("rejects a code when the event ended more than 7 days ago", async () => {
    const event = await createEvent(new Date(Date.now() - 8 * DAY_MS));
    const participant = await createParticipant(event.uuid);

    const { qr } = await service.issue(participant.uuid);

    expect(await service.verify(event.uuid, qr)).toEqual({
      valid: false,
      reason: "EXPIRED",
    });
  });

  it("uses separate keys per event and rejects codes across events", async () => {
    const eventA = await createEvent();
    const eventB = await createEvent();
    const participant = await createParticipant(eventA.uuid);

    const { qr } = await service.issue(participant.uuid);

    expect(await service.getPublicKey(eventB.uuid)).not.toBe(
      await service.getPublicKey(eventA.uuid),
    );
    expect(await service.verify(eventB.uuid, qr)).toEqual(INVALID);
  });

  it("does not create a key when verifying", async () => {
    const eventA = await createEvent();
    const eventB = await createEvent();
    const participant = await createParticipant(eventA.uuid);
    const { qr } = await service.issue(participant.uuid);

    expect(await service.verify(eventB.uuid, qr)).toEqual(INVALID);
    expect(await countKeys(eventB.uuid)).toBe(0);
  });

  it("can be verified by a client that follows only the documented format", async () => {
    const event = await createEvent();
    const participant = await createParticipant(event.uuid);
    const { qr } = await service.issue(participant.uuid);
    const publicKey = await service.getPublicKey(event.uuid);

    const [body, signature] = qr.split(".");
    const key = await webcrypto.subtle.importKey(
      "raw",
      Buffer.from(publicKey, "base64url"),
      { name: "Ed25519" },
      false,
      ["verify"],
    );

    expect(
      await webcrypto.subtle.verify(
        { name: "Ed25519" },
        key,
        Buffer.from(signature, "base64url"),
        new TextEncoder().encode(body),
      ),
    ).toBe(true);
  });

  // Postgres matches UUIDs in any letter case, the key encryption and the code do not.
  describe("with uppercase UUIDs from the caller", () => {
    it("creates a key that can still issue codes", async () => {
      const event = await createEvent();
      const participant = await createParticipant(event.uuid);

      await service.getPublicKey(event.uuid.toUpperCase());
      const { qr } = await service.issue(participant.uuid);

      expect(await service.verify(event.uuid, qr)).toMatchObject({
        valid: true,
      });
    });

    it("verifies a code of the event", async () => {
      const event = await createEvent();
      const participant = await createParticipant(event.uuid);
      const { qr } = await service.issue(participant.uuid);

      expect(await service.verify(event.uuid.toUpperCase(), qr)).toMatchObject({
        valid: true,
      });
    });

    it("issues a code with the UUID stored in the database", async () => {
      const event = await createEvent();
      const participant = await createParticipant(event.uuid);

      const { qr } = await service.issue(participant.uuid.toUpperCase());

      expect(await service.verify(event.uuid, qr)).toMatchObject({
        payload: { participantUuid: participant.uuid },
      });
    });
  });

  it("throws NotFoundException for an unknown participant or event", async () => {
    await expect(service.issue(randomUUID())).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.getPublicKey(randomUUID())).rejects.toThrow(
      NotFoundException,
    );
  });

  it("deletes the key together with the event", async () => {
    const event = await createEvent();
    await service.getPublicKey(event.uuid);

    await prisma.event.delete({ where: { uuid: event.uuid } });

    expect(await countKeys(event.uuid)).toBe(0);
  });
});
