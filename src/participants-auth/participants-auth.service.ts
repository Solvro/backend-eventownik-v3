import { createHmac, randomInt } from "node:crypto";
import { generateToken, hashToken } from "src/common/utils/token.utility";
import { PrismaService } from "src/prisma/prisma.service";

import { Injectable, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";

import { ParticipantTokenResponseDto } from "./dto/participant-token-response.dto";
import { RequestLoginCodeRequestDTO } from "./dto/request-code-request.dto";
import { CodeVerificationRequestDTO } from "./dto/verify-code-request.dto";
import { ParticipantsAuthEmailService } from "./participants-auth-email.service";
import { ParticipantJwtPayload } from "./participants-jwt.strategy";

const LOGIN_CODE_TTL_MINUTES = 10;
const MAX_CODE_ATTEMPTS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ParticipantsAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly participantsAuthEmailService: ParticipantsAuthEmailService,
  ) {}

  async sendLoginCode({ email }: RequestLoginCodeRequestDTO): Promise<void> {
    const participant = await this.prisma.participant.findFirst({
      where: { email },
      select: { uuid: true },
    });

    if (participant === null) {
      return;
    }

    const loginCode = this.generateLoginCode();
    const codeHash = this.hashLoginCode(email, loginCode);
    const expiresAt = new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60 * 1000);

    await this.prisma.participantLoginCode.upsert({
      where: { email },
      create: { email, codeHash, expiresAt },
      update: { codeHash, expiresAt, attempts: 0 },
    });

    await this.participantsAuthEmailService.enqueueLoginCodeEmail({
      to: email,
      code: loginCode,
      expiresAt: expiresAt.toISOString(),
      expiresInMinutes: LOGIN_CODE_TTL_MINUTES,
    });
  }

  async verifyCode({
    email,
    code,
  }: CodeVerificationRequestDTO): Promise<ParticipantTokenResponseDto> {
    const attempt = await this.prisma.participantLoginCode.updateMany({
      where: {
        email,
        attempts: { lt: MAX_CODE_ATTEMPTS },
        expiresAt: { gt: new Date() },
      },
      data: { attempts: { increment: 1 } },
    });

    if (attempt.count === 0) {
      throw new UnauthorizedException("Invalid or expired login code");
    }

    const consumed = await this.prisma.participantLoginCode.deleteMany({
      where: {
        email,
        codeHash: this.hashLoginCode(email, code),
        expiresAt: { gt: new Date() },
      },
    });

    if (consumed.count === 0) {
      throw new UnauthorizedException("Invalid or expired login code");
    }

    const account = await this.prisma.participantAccount.upsert({
      where: { email },
      create: { email },
      update: {},
    });

    const { token, hashedToken } = generateToken();
    const refreshToken = await this.prisma.participantRefreshToken.create({
      data: {
        accountUuid: account.uuid,
        token: hashedToken,
        expiresAt: this.refreshTokenExpiry(),
      },
    });

    return {
      access_token: this.signAccessToken(account.uuid, refreshToken.uuid),
      refresh_token: token,
    };
  }

  async refresh(token: string): Promise<ParticipantTokenResponseDto> {
    const stored = await this.prisma.participantRefreshToken.findUnique({
      where: { token: hashToken(token) },
    });

    if (stored === null) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    const extended = await this.prisma.participantRefreshToken.updateMany({
      where: { uuid: stored.uuid, expiresAt: { gt: new Date() } },
      data: { expiresAt: this.refreshTokenExpiry() },
    });

    if (extended.count === 0) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    return {
      access_token: this.signAccessToken(stored.accountUuid, stored.uuid),
      refresh_token: token,
    };
  }

  async logout(token: string): Promise<void> {
    await this.prisma.participantRefreshToken.deleteMany({
      where: { token: hashToken(token) },
    });
  }

  private generateLoginCode(): string {
    return randomInt(0, 1_000_000).toString().padStart(6, "0");
  }

  private hashLoginCode(email: string, code: string): string {
    return createHmac(
      "sha256",
      this.configService.getOrThrow<string>("OTP_SECRET"),
    )
      .update(`${email}:${code}`)
      .digest("hex");
  }

  private signAccessToken(accountUuid: string, refreshTokenUuid: string) {
    const payload: ParticipantJwtPayload = {
      sub: accountUuid,
      rtid: refreshTokenUuid,
      typ: "participant",
    };
    return this.jwtService.sign(payload);
  }

  private refreshTokenExpiry(): Date {
    const ttlDays = this.configService.getOrThrow<number>(
      "PARTICIPANT_REFRESH_TOKEN_TTL_DAYS",
    );
    return new Date(Date.now() + ttlDays * DAY_MS);
  }
}
