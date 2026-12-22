-- Marks archived members whose personal data has been erased, and numbers their pseudonyms.

-- AlterTable
ALTER TABLE "members" ADD COLUMN "anonymized_at" TIMESTAMPTZ(6),
ADD COLUMN "anonymous_number" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "members_anonymous_number_key" ON "members"("anonymous_number");
