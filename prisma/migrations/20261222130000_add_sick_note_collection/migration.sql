-- Sick note collection: reminders until the note is uploaded, and the month's notes sent to the
-- accountant with their own email template.

-- AlterEnum
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'sick_note_reminder';

-- CreateEnum
CREATE TYPE "sick_note_export_status" AS ENUM ('pending', 'sent', 'failed');

-- AlterTable: existing rows get the same defaults as `payrollSettingsDefaults` in code.
ALTER TABLE "payroll_settings"
    ADD COLUMN "sick_note_subject_template" TEXT NOT NULL DEFAULT 'Orvosi igazolások {year} {months}',
    ADD COLUMN "sick_note_body_template" TEXT NOT NULL DEFAULT E'Sziasztok!\n\nCsatolom a(z) {year} {months} havi orvosi igazolásokat ({count} db):\n{list}\n\nÜdv,\nRollout Office',
    ADD COLUMN "sick_note_attachment_mode" VARCHAR(8) NOT NULL DEFAULT 'files',
    ADD CONSTRAINT "payroll_settings_sick_note_attachment_mode_check" CHECK ("sick_note_attachment_mode" IN ('files', 'zip'));

ALTER TABLE "payroll_settings"
    ALTER COLUMN "sick_note_subject_template" DROP DEFAULT,
    ALTER COLUMN "sick_note_body_template" DROP DEFAULT;

-- CreateTable
CREATE TABLE "sick_note_exports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "recipients" TEXT[],
    "cc" TEXT[],
    "subject" TEXT NOT NULL,
    "attachment_mode" VARCHAR(8) NOT NULL,
    "leave_ids" UUID[],
    "document_ids" UUID[],
    "status" "sick_note_export_status" NOT NULL DEFAULT 'pending',
    "idempotency_key" TEXT NOT NULL,
    "message_id" TEXT,
    "error" TEXT,
    "sent_by_member_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "sick_note_exports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sick_note_exports_month_check" CHECK ("month" BETWEEN 1 AND 12),
    CONSTRAINT "sick_note_exports_documents_check" CHECK (cardinality("document_ids") > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "sick_note_exports_idempotency_key_key" ON "sick_note_exports"("idempotency_key");

-- CreateIndex
CREATE INDEX "sick_note_exports_year_month_created_at_idx" ON "sick_note_exports"("year", "month", "created_at");

-- AddForeignKey
ALTER TABLE "sick_note_exports" ADD CONSTRAINT "sick_note_exports_sent_by_member_id_fkey" FOREIGN KEY ("sent_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
