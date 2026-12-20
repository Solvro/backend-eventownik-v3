-- AlterTable
ALTER TABLE "Forms" ADD COLUMN     "allowCompanions" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "maxCompanions" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "Participants" ADD COLUMN     "companionOfUuid" UUID;

-- CreateIndex
CREATE INDEX "Participants_companionOfUuid_idx" ON "Participants"("companionOfUuid");

-- AddForeignKey
ALTER TABLE "Participants" ADD CONSTRAINT "Participants_companionOfUuid_fkey" FOREIGN KEY ("companionOfUuid") REFERENCES "Participants"("uuid") ON DELETE SET NULL ON UPDATE CASCADE;
