import { Queue } from "bullmq";

import { InjectQueue } from "@nestjs/bullmq";
import { Injectable } from "@nestjs/common";

import {
  PARTICIPANT_AUTH_EMAIL_QUEUE_NAME,
  PARTICIPANT_LOGIN_CODE_JOB_NAME,
} from "./participants-auth-email.constants";

export interface ParticipantLoginCodeEmailJobData {
  to: string;
  code: string;
  expiresAt: string;
  expiresInMinutes: number;
}

@Injectable()
export class ParticipantsAuthEmailService {
  constructor(
    @InjectQueue(PARTICIPANT_AUTH_EMAIL_QUEUE_NAME)
    private readonly emailQueue: Queue,
  ) {}

  async enqueueLoginCodeEmail(
    data: ParticipantLoginCodeEmailJobData,
  ): Promise<void> {
    await this.emailQueue.add(
      PARTICIPANT_LOGIN_CODE_JOB_NAME,
      {
        to: data.to,
        code: data.code,
        expiresAt: data.expiresAt,
        expiresInMinutes: data.expiresInMinutes,
      } satisfies ParticipantLoginCodeEmailJobData,
      {
        attempts: 3,
        backoff: {
          delay: 1000,
          type: "exponential",
        },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }
}
