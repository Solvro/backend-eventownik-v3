import { createHmac, randomInt } from "node:crypto";
import { generateToken, hashToken } from "src/common/utils/token.util";
import { ParticipantsService } from "src/participants/participants.service";
import { PrismaService } from "src/prisma/prisma.service";

import { Injectable, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";

import { CodeVerificationRequestDTO } from "./dto/code-verification-rquest.dto";
import { ParticipantTokenResponseDto } from "./dto/participant-token-response.dto";
import { RequestLoginCodeRequestDTO } from "./dto/request-code-request.dto";
import { ParticipantsAuthEmailService } from "./participants-auth-email.service";
import { ParticipantJwtPayload } from "./participants-jwt.strategy";

const LOGIN_CODE_TTL_MINUTES = 10;

@Injectable()
export class ParticipantsAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly participantsService: ParticipantsService,
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly participantsAuthEmailService: ParticipantsAuthEmailService,
  ) {}

  async sendLoginCode(
    requestLoginCodeRequestDTO: RequestLoginCodeRequestDTO,
  ): Promise<void> {
    const email = requestLoginCodeRequestDTO.email;

    const participantExists =
      await this.participantsService.existsByEmail(email);

    if (!participantExists) {
      return;
    }

    const loginCode = this.generateLoginCode();
    const loginCodeHash = this.hashLoginCode(email, loginCode);
    const expiresAt = new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60 * 1000);

    await this.prisma.participantLoginCode.upsert({
      where: { email },
      create: {
        email,
        codeHash: loginCodeHash,
        expiresAt,
      },
      update: {
        codeHash: loginCodeHash,
        expiresAt,
        attempts: 0,
      },
    });

    await this.participantsAuthEmailService.enqueueLoginCodeEmail({
      to: email,
      code: loginCode,
      expiresAt: expiresAt.toISOString(),
      expiresInMinutes: LOGIN_CODE_TTL_MINUTES,
    });
  }

  async verifyCode(
    codeVerificationRequestDTO: CodeVerificationRequestDTO,
  ): Promise<ParticipantTokenResponseDto> {
    const { email, code } = codeVerificationRequestDTO;

    const result = await this.prisma.participantLoginCode.updateMany({
      where: { email, attempts: { lt: 5 }, expiresAt: { gt: new Date() } },
      data: { attempts: { increment: 1 } },
    });

    if (!result.count) {
      throw new UnauthorizedException("Invalid or expired login code");
    }

    const codeHash = this.hashLoginCode(email, code);

    const consumed = await this.prisma.participantLoginCode.deleteMany({
      where: {
        email,
        codeHash,
        expiresAt: { gt: new Date() },
      },
    });

    if (!consumed.count) {
      throw new UnauthorizedException("Invalid or expired login code");
    }

    const participantAccount = await this.prisma.participantAccount.upsert({
      where: { email },
      create: { email },
      update: {},
    });

    const { refreshTokenUuid, refreshToken } = await this.generateRefreshToken(
      participantAccount.uuid,
    );

    const payload: ParticipantJwtPayload = {
      sub: participantAccount.uuid,
      rtid: refreshTokenUuid,
      typ: "participant",
    };

    const accessToken = this.jwtService.sign(payload);

    return { access_token: accessToken, refresh_token: refreshToken };
  }

  // async refresh(): Promise<void> {}

  async logout(refreshToken: string): Promise<void> {
    const hashedToken = hashToken(refreshToken);

    await this.prisma.participantRefreshToken.deleteMany({
      where: { token: hashedToken },
    });
  }

  generateLoginCode(): string {
    return randomInt(0, 1_000_000).toString().padStart(6, "0");
  }

  hashLoginCode(email: string, code: string): string {
    return createHmac(
      "sha256",
      this.configService.getOrThrow<string>("OTP_SECRET"),
    )
      .update(`${email}:${code}`)
      .digest("hex");
  }

  async generateRefreshToken(accountUuid: string): Promise<{
    refreshTokenUuid: string;
    refreshToken: string;
  }> {
    const { token, hashedToken } = generateToken();

    const ttlDays = this.configService.getOrThrow<number>(
      "PARTICIPANT_REFRESH_TOKEN_TTL_DAYS",
    );

    const participantRefreshToken =
      await this.prisma.participantRefreshToken.create({
        data: {
          accountUuid,
          token: hashedToken,
          expiresAt: new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000),
        },
      });

    return {
      refreshTokenUuid: participantRefreshToken.uuid,
      refreshToken: token,
    };
  }
}
