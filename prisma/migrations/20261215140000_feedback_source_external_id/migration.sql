-- AlterTable
ALTER TABLE "Feedback" ADD COLUMN "externalId" TEXT;
ALTER TABLE "Feedback" ADD COLUMN "source" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Feedback_source_externalId_key" ON "Feedback"("source", "externalId");
