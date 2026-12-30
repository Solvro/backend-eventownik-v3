-- CreateEnum
CREATE TYPE "FileUsage" AS ENUM ('FORM_ATTRIBUTE', 'EMAIL_ATTACHMENT');

-- CreateEnum
CREATE TYPE "UploaderType" AS ENUM ('ORGANIZER', 'PARTICIPANT', 'ANONYMOUS');

-- CreateTable
CREATE TABLE "StoredFiles" (
    "uuid" UUID NOT NULL,
    "bucket" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "thumbnailKey" TEXT,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "usage" "FileUsage" NOT NULL,
    "uploaderType" "UploaderType" NOT NULL,
    "uploaderUuid" UUID,
    "eventUuid" UUID NOT NULL,
    "formUuid" UUID,
    "sourceIp" TEXT,
    "ownerEventUuid" UUID,
    "ownerParticipantUuid" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "deletionStartedAt" TIMESTAMP(3),

    CONSTRAINT "StoredFiles_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE INDEX "StoredFiles_claimedAt_createdAt_idx" ON "StoredFiles"("claimedAt", "createdAt");

-- CreateIndex
CREATE INDEX "StoredFiles_deletionStartedAt_idx" ON "StoredFiles"("deletionStartedAt");

-- CreateIndex
CREATE INDEX "StoredFiles_ownerEventUuid_idx" ON "StoredFiles"("ownerEventUuid");

-- CreateIndex
CREATE INDEX "StoredFiles_ownerParticipantUuid_idx" ON "StoredFiles"("ownerParticipantUuid");

-- CreateIndex
CREATE UNIQUE INDEX "StoredFiles_bucket_key_key" ON "StoredFiles"("bucket", "key");

-- AddForeignKey
ALTER TABLE "StoredFiles" ADD CONSTRAINT "StoredFiles_ownerEventUuid_fkey" FOREIGN KEY ("ownerEventUuid") REFERENCES "Events"("uuid") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoredFiles" ADD CONSTRAINT "StoredFiles_ownerParticipantUuid_fkey" FOREIGN KEY ("ownerParticipantUuid") REFERENCES "Participants"("uuid") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddCheckConstraint
ALTER TABLE "StoredFiles" ADD CONSTRAINT "StoredFiles_single_owner_check" CHECK (num_nonnulls("ownerEventUuid", "ownerParticipantUuid") <= 1);

-- AddCheckConstraint
ALTER TABLE "StoredFiles" ADD CONSTRAINT "StoredFiles_owner_requires_claim_check" CHECK ("claimedAt" IS NOT NULL OR num_nonnulls("ownerEventUuid", "ownerParticipantUuid") = 0);
