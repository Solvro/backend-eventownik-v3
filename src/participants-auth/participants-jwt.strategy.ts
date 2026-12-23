import { ExtractJwt, Strategy } from "passport-jwt";

import { Injectable, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PassportStrategy } from "@nestjs/passport";

import { PrismaService } from "../prisma/prisma.service";

export interface ParticipantJwtPayload {
  sub: string;
  rtid: string;
  typ: "participant";
}

export interface ParticipantIdentity {
  accountUuid: string;
  refreshTokenUuid: string;
  email: string;
}

@Injectable()
export class ParticipantsJwtStrategy extends PassportStrategy(
  Strategy,
  "participants-jwt",
) {
  constructor(
    configService: ConfigService,
    private prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>("PARTICIPANT_JWT_SECRET"),
      issuer: "eventownik",
      audience: "participant-app",
    });
  }

  async validate(payload: ParticipantJwtPayload): Promise<ParticipantIdentity> {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (payload.typ !== "participant") {
      throw new UnauthorizedException();
    }

    const refreshToken = await this.prisma.participantRefreshToken.findFirst({
      where: {
        uuid: payload.rtid,
        accountUuid: payload.sub,
        expiresAt: { gt: new Date() },
      },
      select: { account: { select: { email: true } } },
    });

    if (refreshToken === null) {
      throw new UnauthorizedException();
    }

    return {
      accountUuid: payload.sub,
      refreshTokenUuid: payload.rtid,
      email: refreshToken.account.email,
    };
  }
}
