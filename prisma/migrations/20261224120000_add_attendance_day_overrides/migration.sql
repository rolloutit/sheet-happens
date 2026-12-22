-- An admin's per-day correction of the attendance record's working hours (docs/leave-allowance-timesheet-export.md §5).

-- CreateTable
CREATE TABLE "attendance_day_overrides" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "start_minute" INTEGER NOT NULL,
    "end_minute" INTEGER NOT NULL,
    "created_by_member_id" UUID,
    "updated_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "attendance_day_overrides_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "attendance_day_overrides_minutes_check" CHECK ("start_minute" >= 0 AND "start_minute" < "end_minute" AND "end_minute" <= 1440)
);

-- CreateIndex
CREATE INDEX "attendance_day_overrides_date_idx" ON "attendance_day_overrides"("date");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_day_overrides_member_id_date_key" ON "attendance_day_overrides"("member_id", "date");

-- AddForeignKey
ALTER TABLE "attendance_day_overrides" ADD CONSTRAINT "attendance_day_overrides_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_day_overrides" ADD CONSTRAINT "attendance_day_overrides_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_day_overrides" ADD CONSTRAINT "attendance_day_overrides_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

