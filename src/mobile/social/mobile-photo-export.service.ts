import archiver from "archiver";
import path from "node:path";
import type { Readable } from "node:stream";
import { PrismaService } from "src/prisma/prisma.service";

import { Injectable, Logger, NotFoundException } from "@nestjs/common";

import { MobileImageService } from "../common/mobile-image.service";

interface ExportEntry {
  path: string;
  key: string;
}

interface ParticipantLabel {
  uuid: string;
  email: string;
  mobileProfile: { displayName: string } | null;
}

function sanitize(value: string): string {
  return value.replaceAll(/[^\p{L}\p{N}._ -]+/gu, "_").slice(0, 60);
}

function participantLabel(participant: ParticipantLabel): string {
  const name = participant.mobileProfile?.displayName ?? participant.email;
  return `${sanitize(name)}-${participant.uuid.slice(0, 8)}`;
}

const participantSelect = {
  uuid: true,
  email: true,
  mobileProfile: { select: { displayName: true } },
} as const;

@Injectable()
export class MobilePhotoExportService {
  private readonly logger = new Logger(MobilePhotoExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mobileImageService: MobileImageService,
  ) {}

  /** Zip of every bingo, BeerReal and soundboard photo of the event, streamed from storage */
  async exportPhotos(
    eventUuid: string,
  ): Promise<{ stream: Readable; fileName: string }> {
    const event = await this.prisma.event.findUnique({
      where: { uuid: eventUuid },
      select: { slug: true },
    });
    if (event === null) {
      throw new NotFoundException("Event not found");
    }

    const entries = await this.collectEntries(eventUuid);

    const archive = archiver("zip", { store: true });
    archive.on("error", (error) => {
      this.logger.error(`Photo export failed: ${error.message}`);
    });
    void this.appendAll(archive, entries);

    return { stream: archive, fileName: `${event.slug}-mobile-photos.zip` };
  }

  private async appendAll(
    archive: archiver.Archiver,
    entries: ExportEntry[],
  ): Promise<void> {
    for (const entry of entries) {
      try {
        archive.append(await this.mobileImageService.stream(entry.key), {
          name: entry.path,
        });
        // Archiver processes entries one at a time; waiting keeps open S3 streams to one
        await new Promise<void>((resolve) => {
          archive.once("entry", () => {
            resolve();
          });
        });
      } catch (error) {
        this.logger.error(`Skipping ${entry.key}: ${String(error)}`);
      }
    }
    await archive.finalize();
  }

  private async collectEntries(eventUuid: string): Promise<ExportEntry[]> {
    const [completions, rounds, pads] = await Promise.all([
      this.prisma.mobileBingoCompletion.findMany({
        where: { task: { eventUuid }, photoKey: { not: null } },
        select: {
          photoKey: true,
          task: { select: { text: true, order: true } },
          participant: { select: participantSelect },
        },
        orderBy: { createdAt: "asc" },
      }),
      this.prisma.mobileBerealRound.findMany({
        where: { eventUuid },
        orderBy: { startedAt: "asc" },
        select: {
          startedAt: true,
          posts: {
            select: {
              photoKey: true,
              selfieKey: true,
              participant: { select: participantSelect },
            },
          },
        },
      }),
      this.prisma.mobileSoundboardPad.findMany({
        where: { eventUuid, imageKey: { not: null } },
        select: { slot: true, imageKey: true },
      }),
    ]);

    const entries: ExportEntry[] = [];

    for (const completion of completions) {
      if (completion.photoKey === null) {
        continue;
      }
      const task = `${String(completion.task.order).padStart(2, "0")} ${sanitize(completion.task.text)}`;
      entries.push({
        path: `bingo/${task}/${participantLabel(completion.participant)}${path.extname(completion.photoKey)}`,
        key: completion.photoKey,
      });
    }

    for (const [index, round] of rounds.entries()) {
      const folder = `bereal/round-${String(index + 1).padStart(2, "0")}-${round.startedAt.toISOString().slice(0, 10)}`;
      for (const post of round.posts) {
        const label = participantLabel(post.participant);
        entries.push({
          path: `${folder}/${label}${path.extname(post.photoKey)}`,
          key: post.photoKey,
        });
        if (post.selfieKey !== null) {
          entries.push({
            path: `${folder}/${label}-selfie${path.extname(post.selfieKey)}`,
            key: post.selfieKey,
          });
        }
      }
    }

    for (const pad of pads) {
      if (pad.imageKey !== null) {
        entries.push({
          path: `soundboard/pad-${String(pad.slot + 1)}${path.extname(pad.imageKey)}`,
          key: pad.imageKey,
        });
      }
    }

    return entries;
  }
}
