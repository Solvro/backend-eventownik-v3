import { getQueueToken } from "@nestjs/bullmq";
import { Test } from "@nestjs/testing";
import type { TestingModule } from "@nestjs/testing";

import {
  PARTICIPANT_AUTH_EMAIL_QUEUE_NAME,
  PARTICIPANT_LOGIN_CODE_JOB_NAME,
} from "./participants-auth-email.constants";
import type { ParticipantLoginCodeEmailJobData } from "./participants-auth-email.service";
import { ParticipantsAuthEmailService } from "./participants-auth-email.service";

describe("ParticipantsAuthEmailService", () => {
  let service: ParticipantsAuthEmailService;

  const mockQueue = {
    add: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ParticipantsAuthEmailService,
        {
          provide: getQueueToken(PARTICIPANT_AUTH_EMAIL_QUEUE_NAME),
          useValue: mockQueue,
        },
      ],
    }).compile();

    service = module.get<ParticipantsAuthEmailService>(
      ParticipantsAuthEmailService,
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("enqueues a login code email job that removes completed and failed jobs", async () => {
    const jobData: ParticipantLoginCodeEmailJobData = {
      to: "participant@example.com",
      code: "123456",
      expiresAt: "2026-12-21T21:05:00.000Z",
      expiresInMinutes: 10,
    };

    await service.enqueueLoginCodeEmail(jobData);

    expect(mockQueue.add).toHaveBeenCalledWith(
      PARTICIPANT_LOGIN_CODE_JOB_NAME,
      jobData,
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
  });
});
