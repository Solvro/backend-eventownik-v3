import { MailerService } from "@nestjs-modules/mailer";
import type { Job } from "bullmq";

import { Logger } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { TestingModule } from "@nestjs/testing";

import { ParticipantsAuthEmailConsumer } from "./participants-auth-email.consumer";
import type { ParticipantLoginCodeEmailJobData } from "./participants-auth-email.service";

describe("ParticipantsAuthEmailConsumer", () => {
  let consumer: ParticipantsAuthEmailConsumer;

  const mockMailerService = {
    sendMail: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ParticipantsAuthEmailConsumer,
        {
          provide: MailerService,
          useValue: mockMailerService,
        },
      ],
    }).compile();

    consumer = module.get<ParticipantsAuthEmailConsumer>(
      ParticipantsAuthEmailConsumer,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it("sends the participant-login-code template when the code has not expired", async () => {
    const job = {
      data: {
        to: "participant@example.com",
        code: "042199",
        expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        expiresInMinutes: 10,
      } satisfies ParticipantLoginCodeEmailJobData,
    } as unknown as Job<ParticipantLoginCodeEmailJobData>;

    await consumer.process(job);

    expect(mockMailerService.sendMail).toHaveBeenCalledWith({
      to: "participant@example.com",
      subject: "Eventownik — Kod logowania",
      template: "participant-login-code",
      context: { code: "042199", expiresInMinutes: 10 },
    });
  });

  it("skips sending when the login code has already expired", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const job = {
      data: {
        to: "participant@example.com",
        code: "042199",
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        expiresInMinutes: 10,
      } satisfies ParticipantLoginCodeEmailJobData,
    } as unknown as Job<ParticipantLoginCodeEmailJobData>;

    await consumer.process(job);

    expect(mockMailerService.sendMail).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      "Skipping expired login code email for participant@example.com",
    );
  });

  it("logs the failure without leaking the code and rethrows the error", async () => {
    const errorSpy = jest.spyOn(Logger.prototype, "error").mockImplementation();
    const smtpError = new Error("SMTP connection failed");
    mockMailerService.sendMail.mockRejectedValue(smtpError);

    const job = {
      data: {
        to: "participant@example.com",
        code: "987654",
        expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        expiresInMinutes: 10,
      } satisfies ParticipantLoginCodeEmailJobData,
    } as unknown as Job<ParticipantLoginCodeEmailJobData>;

    await expect(consumer.process(job)).rejects.toThrow(smtpError);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const loggedArguments = JSON.stringify(errorSpy.mock.calls);
    expect(loggedArguments).not.toContain("987654");
    expect(loggedArguments).toContain("participant@example.com");
  });
});
