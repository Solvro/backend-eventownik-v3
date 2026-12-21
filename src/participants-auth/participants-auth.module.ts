import type { SignOptions } from "jsonwebtoken";
import { ParticipantsModule } from "src/participants/participants.module";
import { PrismaModule } from "src/prisma/prisma.module";

import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { JwtModule } from "@nestjs/jwt";

import { PARTICIPANT_AUTH_EMAIL_QUEUE_NAME } from "./participants-auth-email.constants";
import { ParticipantsAuthEmailConsumer } from "./participants-auth-email.consumer";
import { ParticipantsAuthEmailService } from "./participants-auth-email.service";
import { ParticipantsAuthController } from "./participants-auth.controller";
import { ParticipantsAuthService } from "./participants-auth.service";
import { ParticipantsJwtStrategy } from "./participants-jwt.strategy";

@Module({
  imports: [
    PrismaModule,
    ParticipantsModule,
    BullModule.registerQueue({
      name: PARTICIPANT_AUTH_EMAIL_QUEUE_NAME,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          delay: 1000,
          type: "exponential",
        },
        removeOnComplete: true,
        removeOnFail: true,
      },
    }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>("PARTICIPANT_JWT_SECRET"),
        signOptions: {
          expiresIn: config.getOrThrow<string>(
            "PARTICIPANT_JWT_EXPIRES_IN",
          ) as SignOptions["expiresIn"],
          issuer: "eventownik",
          audience: "participant-app",
        },
        verifyOptions: {
          issuer: "eventownik",
          audience: "participant-app",
        },
      }),
    }),
  ],
  controllers: [ParticipantsAuthController],
  providers: [
    ParticipantsAuthService,
    ParticipantsJwtStrategy,
    ParticipantsAuthEmailService,
    ParticipantsAuthEmailConsumer,
  ],
})
export class ParticipantsAuthModule {}
