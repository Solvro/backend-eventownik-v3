import type { Request } from "express";
import { TurnstileGuard } from "src/common/guards/turnstile.guard";
import { FormWithDefinitions } from "src/forms/entities/form-with-definitions.entity";

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
} from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";

import { FormSubmitionDto } from "./dto/form-submition.dto";
import { FileUploadResponseDto } from "./dto/upload-file.dto";
import { FormsService } from "./forms.service";

/**
 * Per IP. A registration can carry files of the participant and up to 20 companions,
 * and each file is a separate request
 */
const MAX_UPLOADS_PER_MINUTE = 60;

@ApiTags("Public")
@ApiTags("FormsPublic")
@ApiTags("Forms")
@Controller("/public/events/:eventSlug/forms")
export class FormsPublicController {
  constructor(
    private readonly formsService: FormsService,
    private readonly configService: ConfigService,
  ) {}

  @Get(":id")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Get a form by id for an event" })
  @ApiParam({ name: "eventSlug", description: "Event slug of the event" })
  @ApiParam({ name: "id", description: "UUID of the form" })
  @ApiOkResponse({
    description: "Form retrieved successfully.",
    type: FormWithDefinitions,
  })
  @ApiNotFoundResponse({ description: "Event or Form not found." })
  async findOne(
    @Param("eventSlug") eventSlug: string,
    @Param("id", ParseUUIDPipe) formId: string,
  ) {
    return this.formsService.findOnePublic(formId, eventSlug);
  }

  @Post(":id/files")
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "Upload a single file for a form" })
  @ApiParam({ name: "eventSlug", description: "Event slug of the event" })
  @ApiParam({ name: "id", description: "UUID of the form" })
  @ApiConsumes("multipart/form-data")
  @ApiCreatedResponse({
    description: "File uploaded successfully.",
    type: FileUploadResponseDto,
  })
  @ApiBadRequestResponse({
    description: "File size exceeds maximum or file type is not allowed.",
  })
  @ApiNotFoundResponse({ description: "Event or Form not found." })
  @ApiTooManyRequestsResponse({ description: "Too many upload requests." })
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: MAX_UPLOADS_PER_MINUTE, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor("file"))
  async uploadFile(
    @Param("eventSlug") eventSlug: string,
    @Param("id", ParseUUIDPipe) formId: string,
    @UploadedFile() file: Express.Multer.File,
    @Req() request: Request,
  ) {
    await this.formsService.findOneBySlug(formId, eventSlug);
    const sourceIp = request.ip ?? request.socket.remoteAddress ?? "unknown";
    return this.formsService.uploadSingleFile(
      file,
      formId,
      sourceIp,
      this.configService,
    );
  }

  @Post(":id/submit")
  @HttpCode(HttpStatus.OK)
  @UseGuards(TurnstileGuard)
  @ApiOperation({
    summary: "Submit a form for an event",
    description:
      "Registers a new participant on the registration form, or updates attributes of an existing participant (identified by editToken) on other forms. Participant email cannot be changed through public forms.",
  })
  @ApiParam({ name: "eventSlug", description: "Event slug of the event" })
  @ApiParam({ name: "id", description: "UUID of the form" })
  @ApiConsumes("application/json")
  @ApiOkResponse({ description: "Form submitted successfully." })
  @ApiNotFoundResponse({
    description: "Event, Form, or Participant (for editToken) not found.",
  })
  @ApiBadRequestResponse({
    description:
      "Form is closed or invalid, the event is full, GDPR consent or terms acceptance is missing on the registration form, companions are not allowed or exceed the limit, or there are not enough places left for everyone.",
  })
  @ApiConflictResponse({
    description:
      "An email (of the participant or of a companion) is already registered for the event. The body lists them in takenEmails.",
  })
  async submit(
    @Param("eventSlug") eventSlug: string,
    @Param("id", ParseUUIDPipe) formId: string,
    @Body() submissionData: FormSubmitionDto,
    @Req() request: Request,
  ) {
    return this.formsService.formSubmit(eventSlug, formId, submissionData, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });
  }
}
