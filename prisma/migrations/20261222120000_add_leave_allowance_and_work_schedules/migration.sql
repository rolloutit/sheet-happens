CREATE TYPE "work_schedule_preset" AS ENUM ('full_40', 'part_32', 'part_30', 'part_20');

-- No notification_rules rows: a value added here cannot be used in the same transaction, and
-- getNotificationConfiguration() already treats a missing rule as email + in-app enabled.
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'leave_changed_by_admin';
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'leave_holidays_unavailable';

ALTER TABLE "leaves" ADD COLUMN "hr_cancellation_dismissed_at" TIMESTAMPTZ(6);

CREATE TABLE "employment_schedules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "preset" "work_schedule_preset" NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "needs_review" BOOLEAN NOT NULL DEFAULT false,
    "created_by_member_id" UUID,
    "updated_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "employment_schedules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "employment_schedules_date_order_check" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from")
);

CREATE TABLE "leave_allowances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "half_days" INTEGER NOT NULL,
    "note" TEXT,
    "created_by_member_id" UUID NOT NULL,
    "updated_by_member_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "leave_allowances_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "leave_allowances_half_days_check" CHECK ("half_days" >= 0)
);

CREATE INDEX "employment_schedules_member_id_valid_from_idx" ON "employment_schedules"("member_id", "valid_from");
-- At most one open-ended period per member. Overlap itself is checked in code under the member
-- row lock (an exclusion constraint would need btree_gist).
CREATE UNIQUE INDEX "employment_schedules_one_open_period_key"
ON "employment_schedules"("member_id")
WHERE "valid_to" IS NULL;

CREATE UNIQUE INDEX "leave_allowances_member_id_year_key" ON "leave_allowances"("member_id", "year");

ALTER TABLE "employment_schedules" ADD CONSTRAINT "employment_schedules_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employment_schedules" ADD CONSTRAINT "employment_schedules_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "employment_schedules" ADD CONSTRAINT "employment_schedules_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "leave_allowances" ADD CONSTRAINT "leave_allowances_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "leave_allowances" ADD CONSTRAINT "leave_allowances_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "leave_allowances" ADD CONSTRAINT "leave_allowances_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill: every current employee gets an open full-time period from the earlier of their first
-- employee profile period and their earliest live leave, so no recorded leave falls outside
-- employment. Profile periods start at the invitation, not the real first day, so each row is
-- flagged for an admin to review.
INSERT INTO "employment_schedules" ("member_id", "preset", "valid_from", "needs_review", "updated_at")
SELECT
    m."id",
    'full_40',
    LEAST(
        COALESCE(p."first_from", m."created_at"::date),
        COALESCE(l."first_leave", COALESCE(p."first_from", m."created_at"::date))
    ),
    true,
    CURRENT_TIMESTAMP
FROM "members" m
LEFT JOIN (
    SELECT "member_id", MIN("valid_from") AS "first_from"
    FROM "member_profile_periods"
    WHERE "profile" = 'employee'
    GROUP BY "member_id"
) p ON p."member_id" = m."id"
LEFT JOIN (
    SELECT "member_id", MIN("start_date") AS "first_leave"
    FROM "leaves"
    WHERE "deleted_at" IS NULL
    GROUP BY "member_id"
) l ON l."member_id" = m."id"
WHERE m."current_profile" = 'employee'
  AND m."deleted_at" IS NULL
  AND m."status" <> 'deleted';
