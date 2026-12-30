-- AlterTable
ALTER TABLE "Participants" ADD COLUMN     "editToken" TEXT NOT NULL DEFAULT replace((gen_random_uuid())::text || (gen_random_uuid())::text, '-', '');

-- CreateIndex
CREATE UNIQUE INDEX "Participants_editToken_key" ON "Participants"("editToken");
