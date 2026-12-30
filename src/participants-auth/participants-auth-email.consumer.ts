import { MailerService } from "@nestjs-modules/mailer";
import { Job } from "bullmq";

import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";

import { PARTICIPANT_AUTH_EMAIL_QUEUE_NAME } from "./participants-auth-email.constants";
import type { ParticipantLoginCodeEmailJobData } from "./participants-auth-email.service";

@Processor(PARTICIPANT_AUTH_EMAIL_QUEUE_NAME)
export class ParticipantsAuthEmailConsumer extends WorkerHost {
  private readonly logger = new Logger(ParticipantsAuthEmailConsumer.name);

  constructor(private readonly mailerService: MailerService) {
    super();
  }

  async process(job: Job<ParticipantLoginCodeEmailJobData>): Promise<void> {
    const { to, code, expiresAt, expiresInMinutes } = job.data;

    if (new Date(expiresAt).getTime() <= Date.now()) {
      this.logger.warn(`Skipping expired login code email for ${to}`);
      return;
    }

    try {
      await this.mailerService.sendMail({
        to,
        subject: "Eventownik — Kod logowania",
        template: "participant-login-code",
        context: { code, expiresInMinutes },
      });
    } catch (error) {
      this.logger.error(
        `Failed to send participant login code email to ${to}`,
        error instanceof Error ? error.stack : String(error),
      );

      throw error;
    }
  }
}
