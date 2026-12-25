-- The documents to be booked in QUiCK, one row for each (docs/quick-integration.md, step 3). Nothing is
-- put in it yet: invoices follow in step 4, payslips in step 5.

-- CreateEnum
CREATE TYPE "quick_send_kind" AS ENUM ('invoice', 'payslip');

-- CreateEnum
CREATE TYPE "quick_send_status" AS ENUM ('pending', 'sent', 'failed', 'skipped');

-- CreateTable
CREATE TABLE "quick_sends" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" "quick_send_kind" NOT NULL,
    "member_id" UUID NOT NULL,
    "document_key" TEXT NOT NULL,
    "status" "quick_send_status" NOT NULL DEFAULT 'pending',
    "requested_at" TIMESTAMPTZ(6) NOT NULL,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_attempt_at" TIMESTAMPTZ(6),
    "last_error" VARCHAR(40),
    "upload_started_at" TIMESTAMPTZ(6),
    "expense_id" INTEGER,
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "quick_sends_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "quick_sends_status_next_attempt_at_idx" ON "quick_sends"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "quick_sends_member_id_idx" ON "quick_sends"("member_id");

-- CreateIndex
CREATE UNIQUE INDEX "quick_sends_kind_member_id_document_key_key" ON "quick_sends"("kind", "member_id", "document_key");

-- AddForeignKey
ALTER TABLE "quick_sends" ADD CONSTRAINT "quick_sends_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
