-- CreateEnum
CREATE TYPE "leave_sync_channel" AS ENUM ('google_calendar', 'slack');

-- CreateEnum
CREATE TYPE "leave_sync_status" AS ENUM ('pending', 'synced', 'failed', 'skipped');

-- CreateTable
CREATE TABLE "leave_external_syncs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "leave_id" UUID NOT NULL,
    "channel" "leave_sync_channel" NOT NULL,
    "status" "leave_sync_status" NOT NULL DEFAULT 'pending',
    "external_id" TEXT,
    "external_target" TEXT,
    "published" JSONB,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_attempt_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "synced_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "leave_external_syncs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "leave_external_syncs_status_next_attempt_at_idx" ON "leave_external_syncs"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "leave_external_syncs_leave_id_channel_key" ON "leave_external_syncs"("leave_id", "channel");

