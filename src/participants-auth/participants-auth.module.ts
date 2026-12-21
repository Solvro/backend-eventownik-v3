import type { SignOptions } from "jsonwebtoken";
import { ParticipantsModule } from "src/participants/participants.module";
import { PrismaModule } from "src/prisma/prisma.module";

import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { JwtModule } from "@nestjs/jwt";

import { ParticipantsAuthController } from "./participants-auth.controller";
import { ParticipantsAuthService } from "./participants-auth.service";
import { ParticipantsJwtStrategy } from "./participants-jwt.strategy";

@Module({
  imports: [
    PrismaModule,
    ParticipantsModule,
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
  providers: [ParticipantsAuthService, ParticipantsJwtStrategy],
})
export class ParticipantsAuthModule {}
