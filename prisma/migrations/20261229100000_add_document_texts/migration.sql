-- The words `⌘K` finds uploaded files by (docs/universal-search.md §6). A background job fills it, for
-- the files already stored as well, so there is nothing to backfill here.

-- CreateEnum
CREATE TYPE "document_text_status" AS ENUM ('ready', 'no_text', 'failed');

-- CreateTable
CREATE TABLE "document_texts" (
    "document_id" UUID NOT NULL,
    "status" "document_text_status" NOT NULL,
    "words" TEXT NOT NULL DEFAULT '',
    "extractor_version" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "document_texts_pkey" PRIMARY KEY ("document_id")
);

-- CreateIndex
CREATE INDEX "document_texts_words_idx" ON "document_texts" USING GIN ("words" gin_trgm_ops);

-- AddForeignKey
ALTER TABLE "document_texts" ADD CONSTRAINT "document_texts_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
