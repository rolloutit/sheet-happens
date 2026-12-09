-- Weekly time lock (docs/weekly-time-lock.md). Weeks are never closed by a row: the lock is computed
-- from the date and the clock. This table only holds the 24-hour exceptions to it.
CREATE TYPE "time_reopening_source" AS ENUM ('admin', 'timesheet_rejection');

-- No notification_rules rows: a value added here cannot be used in the same transaction, and
-- getNotificationConfiguration() already treats a missing rule as email + in-app enabled.
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'time_reopened';
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'week_closed_summary';
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'closed_week_missing_digest';

-- The weekly reminder runs on a fixed schedule now (Friday and Monday 09:00 Budapest), so the
-- admin-settable weekday and time go. The support address shown in the week-closed summary arrives.
ALTER TABLE "notification_configuration"
DROP COLUMN "weekly_time",
DROP COLUMN "weekly_weekday",
ADD COLUMN "support_email" CITEXT NOT NULL DEFAULT 'hello@rolloutit.net';

CREATE TABLE "time_reopenings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "source" "time_reopening_source" NOT NULL,
    "timesheet_id" UUID,
    "reason" TEXT NOT NULL,
    "opened_at" TIMESTAMPTZ(6) NOT NULL,
    "closes_at" TIMESTAMPTZ(6) NOT NULL,
    "opened_by_member_id" UUID NOT NULL,

    CONSTRAINT "time_reopenings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "time_reopenings_date_order_check" CHECK ("to_date" >= "from_date"),
    CONSTRAINT "time_reopenings_window_check" CHECK ("closes_at" > "opened_at")
);

CREATE INDEX "time_reopenings_member_id_closes_at_idx" ON "time_reopenings"("member_id", "closes_at");
CREATE INDEX "time_reopenings_closes_at_idx" ON "time_reopenings"("closes_at");

ALTER TABLE "time_reopenings"
ADD CONSTRAINT "time_reopenings_member_id_fkey"
FOREIGN KEY ("member_id") REFERENCES "members"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "time_reopenings"
ADD CONSTRAINT "time_reopenings_opened_by_member_id_fkey"
FOREIGN KEY ("opened_by_member_id") REFERENCES "members"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "time_reopenings"
ADD CONSTRAINT "time_reopenings_timesheet_id_fkey"
FOREIGN KEY ("timesheet_id") REFERENCES "timesheets"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
