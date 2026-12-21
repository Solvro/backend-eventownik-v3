-- DropIndex
DROP INDEX "TicketCheckIns_ticketUuid_participantUuid_blockUuid_key";

-- AlterTable
ALTER TABLE "Participants" ALTER COLUMN "ticketToken" SET DEFAULT replace((gen_random_uuid())::text || (gen_random_uuid())::text, '-', '');

-- CreateTable
CREATE TABLE "ParticipantLoginCode" (
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ParticipantLoginCode_pkey" PRIMARY KEY ("email")
);

-- CreateTable
CREATE TABLE "ParticipantAccount" (
    "uuid" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastLoginAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ParticipantAccount_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "ParticipantRefreshToken" (
    "uuid" TEXT NOT NULL,
    "accountUuid" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ParticipantRefreshToken_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE UNIQUE INDEX "ParticipantAccount_email_key" ON "ParticipantAccount"("email");

-- CreateIndex
CREATE UNIQUE INDEX "ParticipantRefreshToken_token_key" ON "ParticipantRefreshToken"("token");

-- CreateIndex
CREATE INDEX "ParticipantRefreshToken_accountUuid_idx" ON "ParticipantRefreshToken"("accountUuid");

-- CreateIndex
CREATE INDEX "ParticipantRefreshToken_expiresAt_idx" ON "ParticipantRefreshToken"("expiresAt");

-- AddForeignKey
ALTER TABLE "ParticipantRefreshToken" ADD CONSTRAINT "ParticipantRefreshToken_accountUuid_fkey" FOREIGN KEY ("accountUuid") REFERENCES "ParticipantAccount"("uuid") ON DELETE CASCADE ON UPDATE CASCADE;
