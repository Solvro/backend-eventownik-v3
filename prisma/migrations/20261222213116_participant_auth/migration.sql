-- CreateTable
CREATE TABLE "ParticipantLoginCodes" (
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ParticipantLoginCodes_pkey" PRIMARY KEY ("email")
);

-- CreateTable
CREATE TABLE "ParticipantAccounts" (
    "uuid" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ParticipantAccounts_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "ParticipantRefreshTokens" (
    "uuid" UUID NOT NULL,
    "accountUuid" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ParticipantRefreshTokens_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE UNIQUE INDEX "ParticipantAccounts_email_key" ON "ParticipantAccounts"("email");

-- CreateIndex
CREATE UNIQUE INDEX "ParticipantRefreshTokens_token_key" ON "ParticipantRefreshTokens"("token");

-- CreateIndex
CREATE INDEX "ParticipantRefreshTokens_accountUuid_idx" ON "ParticipantRefreshTokens"("accountUuid");

-- CreateIndex
CREATE INDEX "ParticipantRefreshTokens_expires_at_idx" ON "ParticipantRefreshTokens"("expires_at");

-- AddForeignKey
ALTER TABLE "ParticipantRefreshTokens" ADD CONSTRAINT "ParticipantRefreshTokens_accountUuid_fkey" FOREIGN KEY ("accountUuid") REFERENCES "ParticipantAccounts"("uuid") ON DELETE CASCADE ON UPDATE CASCADE;
