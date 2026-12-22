import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";

import { ParticipantTokenResponseDto } from "./dto/participant-token-response.dto";
import { RefreshTokenRequestDto } from "./dto/refresh-token-request.dto";
import { RequestLoginCodeRequestDTO } from "./dto/request-code-request.dto";
import { RequestLoginCodeResponseDTO } from "./dto/request-code-response.dto";
import { CodeVerificationRequestDTO } from "./dto/verify-code-request.dto";
import {
  CODE_VERIFICATIONS_PER_EMAIL,
  LOGIN_CODE_REQUESTS_PER_EMAIL,
  ParticipantsAuthThrottlerGuard,
} from "./participants-auth-throttler.guard";
import { ParticipantsAuthService } from "./participants-auth.service";

@ApiTags("Participants Auth")
@Controller("participants-auth")
export class ParticipantsAuthController {
  constructor(
    private readonly participantsAuthService: ParticipantsAuthService,
  ) {}

  @Post("request-code")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ParticipantsAuthThrottlerGuard)
  @Throttle({ email: LOGIN_CODE_REQUESTS_PER_EMAIL })
  @ApiOperation({
    summary: "Request a login code",
    description:
      "Always returns the same response. The code is emailed only when the address belongs to a participant of any event.",
  })
  @ApiOkResponse({ type: RequestLoginCodeResponseDTO })
  @ApiBadRequestResponse({ description: "Email is not valid" })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  async requestCode(
    @Body() requestLoginCodeRequestDTO: RequestLoginCodeRequestDTO,
  ): Promise<RequestLoginCodeResponseDTO> {
    await this.participantsAuthService.sendLoginCode(
      requestLoginCodeRequestDTO,
    );

    return {
      message: "If this email is registered, a login code has been sent.",
    };
  }

  @Post("verify-code")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ParticipantsAuthThrottlerGuard)
  @Throttle({ email: CODE_VERIFICATIONS_PER_EMAIL })
  @ApiOperation({ summary: "Log in with a login code" })
  @ApiOkResponse({ type: ParticipantTokenResponseDto })
  @ApiBadRequestResponse({ description: "Email or code is not valid" })
  @ApiUnauthorizedResponse({ description: "Wrong or expired login code" })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  async verifyCode(
    @Body() codeVerificationRequestDTO: CodeVerificationRequestDTO,
  ): Promise<ParticipantTokenResponseDto> {
    return await this.participantsAuthService.verifyCode(
      codeVerificationRequestDTO,
    );
  }

  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Refresh the access token",
    description:
      "Returns a new access token and the same refresh token, whose expiry is extended. Safe to retry after a lost response.",
  })
  @ApiOkResponse({ type: ParticipantTokenResponseDto })
  @ApiBadRequestResponse({ description: "Refresh token is missing" })
  @ApiUnauthorizedResponse({ description: "Invalid or expired refresh token" })
  async refresh(
    @Body() { refresh_token }: RefreshTokenRequestDto,
  ): Promise<ParticipantTokenResponseDto> {
    return await this.participantsAuthService.refresh(refresh_token);
  }

  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Log out on this device" })
  @ApiNoContentResponse({ description: "Logged out" })
  @ApiBadRequestResponse({ description: "Refresh token is missing" })
  async logout(
    @Body() { refresh_token }: RefreshTokenRequestDto,
  ): Promise<void> {
    await this.participantsAuthService.logout(refresh_token);
  }
}
