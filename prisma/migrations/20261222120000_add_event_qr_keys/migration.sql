-- CreateTable
CREATE TABLE "EventsQrKeys" (
    "uuid" UUID NOT NULL,
    "eventUuid" UUID NOT NULL,
    "publicKey" TEXT NOT NULL,
    "encryptedPrivateKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventsQrKeys_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventsQrKeys_eventUuid_key" ON "EventsQrKeys"("eventUuid");

-- AddForeignKey
ALTER TABLE "EventsQrKeys" ADD CONSTRAINT "EventsQrKeys_eventUuid_fkey" FOREIGN KEY ("eventUuid") REFERENCES "Events"("uuid") ON DELETE CASCADE ON UPDATE CASCADE;

