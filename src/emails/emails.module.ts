import { AuditLogModule } from "src/audit-log/audit-log.module";

import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { MulterModule } from "@nestjs/platform-express";

import { EmailAttachmentsReaperService } from "./email-attachments-reaper.service";
import { EmailAttachmentsService } from "./email-attachments.service";
import { EmailContentParserService } from "./email-content-parser.service";
import { EmailDeliveryService } from "./email-delivery.service";
import { EmailTemplatesService } from "./email-templates.service";
import { EMAIL_QUEUE_NAME } from "./emails.constants";
import { EmailsConsumer } from "./emails.consumer";
import { EmailsController } from "./emails.controller";
import { EmailsListeners } from "./emails.listeners";
import { createAttachmentMulterOptions } from "./utils/attachment-multer-options";

@Module({
  imports: [
    ConfigModule,
    AuditLogModule,
    MulterModule.registerAsync({
      inject: [ConfigService],
      useFactory: createAttachmentMulterOptions,
    }),
    BullModule.registerQueue({
      name: EMAIL_QUEUE_NAME,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          delay: 1000,
          type: "exponential",
        },
        removeOnComplete: true,
        removeOnFail: 100,
      },
    }),
  ],
  controllers: [EmailsController],
  providers: [
    EmailTemplatesService,
    EmailAttachmentsService,
    EmailAttachmentsReaperService,
    EmailContentParserService,
    EmailDeliveryService,
    EmailsConsumer,
    EmailsListeners,
  ],
})
export class EmailsModule {}
