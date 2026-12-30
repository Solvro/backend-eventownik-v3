import { generateKeyPairSync } from "node:crypto";
import type { EventQrKey } from "src/generated/prisma/client";
import { PrismaService } from "src/prisma/prisma.service";

import { Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { decryptPrivateKey, encryptPrivateKey } from "./private-key-cipher";
import {
  QR_CODE_VERSION,
  exportPublicKey,
  signQrCode,
  toUnixSeconds,
  verifyQrCode,
} from "./qr-code";
import type { QrVerificationResult } from "./qr-code";

const VALID_AFTER_EVENT_SECONDS = 7 * 24 * 60 * 60;

export interface IssuedQrCode {
  qr: string;
  expiresAt: Date;
}

@Injectable()
export class QrService {
  private readonly masterKey: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    configService: ConfigService,
  ) {
    this.masterKey = Buffer.from(
      configService.getOrThrow<string>("QR_KEY_ENCRYPTION_KEY"),
      "hex",
    );
  }

  private async getOrCreateKey(eventUuid: string): Promise<EventQrKey> {
    const existing = await this.prisma.eventQrKey.findUnique({
      where: { eventUuid },
    });
    if (existing !== null) {
      return existing;
    }

    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    // skipDuplicates: concurrent first uses must end up with the same key.
    await this.prisma.eventQrKey.createMany({
      data: [
        {
          eventUuid,
          publicKey: exportPublicKey(publicKey),
          encryptedPrivateKey: encryptPrivateKey(
            privateKey,
            this.masterKey,
            eventUuid,
          ),
        },
      ],
      skipDuplicates: true,
    });
    return this.prisma.eventQrKey.findUniqueOrThrow({ where: { eventUuid } });
  }

  async issue(participantUuid: string): Promise<IssuedQrCode> {
    const participant = await this.prisma.participant.findUnique({
      where: { uuid: participantUuid },
      select: { uuid: true, event: { select: { uuid: true, endDate: true } } },
    });
    if (participant === null) {
      throw new NotFoundException("Participant not found");
    }

    const { event } = participant;
    const key = await this.getOrCreateKey(event.uuid);
    const exp = toUnixSeconds(event.endDate) + VALID_AFTER_EVENT_SECONDS;
    const qr = signQrCode(
      {
        v: QR_CODE_VERSION,
        participantUuid: participant.uuid,
        eventUuid: event.uuid,
        iat: toUnixSeconds(new Date()),
        exp,
      },
      decryptPrivateKey(key.encryptedPrivateKey, this.masterKey, event.uuid),
    );
    return { qr, expiresAt: new Date(exp * 1000) };
  }

  async getPublicKey(eventUuid: string): Promise<string> {
    const event = await this.prisma.event.findUnique({
      where: { uuid: eventUuid },
      select: { uuid: true },
    });
    if (event === null) {
      throw new NotFoundException("Event not found");
    }
    const key = await this.getOrCreateKey(event.uuid);
    return key.publicKey;
  }

  async verify(eventUuid: string, code: string): Promise<QrVerificationResult> {
    const key = await this.prisma.eventQrKey.findUnique({
      where: { eventUuid },
      select: { publicKey: true, eventUuid: true },
    });
    if (key === null) {
      return { valid: false, reason: "INVALID" };
    }
    return verifyQrCode(code, key.publicKey, key.eventUuid);
  }
}
