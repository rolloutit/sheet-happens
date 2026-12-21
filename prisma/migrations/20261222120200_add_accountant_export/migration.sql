-- Phase 3 of docs/leave-allowance-timesheet-export.md: payroll settings and the accountant send log.

-- CreateEnum
CREATE TYPE "attendance_export_status" AS ENUM ('pending', 'sent', 'failed');

-- AlterEnum
ALTER TYPE "document_type" ADD VALUE 'attendance_export';

-- CreateTable
CREATE TABLE "payroll_settings" (
    "id" VARCHAR(32) NOT NULL DEFAULT 'system',
    "employer_name" TEXT NOT NULL,
    "workplace" TEXT NOT NULL,
    "accountant_emails" TEXT[],
    "cc_emails" TEXT[],
    "language" VARCHAR(2) NOT NULL DEFAULT 'hu',
    "subject_template" TEXT NOT NULL,
    "body_template" TEXT NOT NULL,
    "updated_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payroll_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payroll_settings_singleton_check" CHECK ("id" = 'system'),
    CONSTRAINT "payroll_settings_language_check" CHECK ("language" IN ('hu', 'en'))
);

-- CreateTable
CREATE TABLE "attendance_exports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "year" INTEGER NOT NULL,
    "months" INTEGER[],
    "recipients" TEXT[],
    "cc" TEXT[],
    "subject" TEXT NOT NULL,
    "status" "attendance_export_status" NOT NULL DEFAULT 'pending',
    "idempotency_key" TEXT NOT NULL,
    "model_hash" TEXT NOT NULL,
    "message_id" TEXT,
    "error" TEXT,
    "document_id" UUID NOT NULL,
    "sent_by_member_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "attendance_exports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "attendance_exports_months_check" CHECK (cardinality("months") > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "attendance_exports_idempotency_key_key" ON "attendance_exports"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_exports_document_id_key" ON "attendance_exports"("document_id");

-- CreateIndex
CREATE INDEX "attendance_exports_year_created_at_idx" ON "attendance_exports"("year", "created_at");

-- AddForeignKey
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_exports" ADD CONSTRAINT "attendance_exports_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_exports" ADD CONSTRAINT "attendance_exports_sent_by_member_id_fkey" FOREIGN KEY ("sent_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

