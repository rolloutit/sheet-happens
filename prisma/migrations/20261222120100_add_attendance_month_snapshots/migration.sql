-- Phase 2 of docs/leave-allowance-timesheet-export.md: the acknowledged attendance record per month.

-- CreateTable
CREATE TABLE "attendance_month_snapshots" (
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "acknowledged_at" TIMESTAMPTZ(6) NOT NULL,
    "acknowledged_by_member_id" UUID NOT NULL,

    CONSTRAINT "attendance_month_snapshots_pkey" PRIMARY KEY ("year","month"),
    CONSTRAINT "attendance_month_snapshots_month_check" CHECK ("month" BETWEEN 1 AND 12)
);

-- AddForeignKey
ALTER TABLE "attendance_month_snapshots" ADD CONSTRAINT "attendance_month_snapshots_acknowledged_by_member_id_fkey" FOREIGN KEY ("acknowledged_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

