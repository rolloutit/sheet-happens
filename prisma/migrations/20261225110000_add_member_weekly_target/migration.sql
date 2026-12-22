-- An admin-set weekly target of hours to log; null follows the work schedule.

-- AlterTable
ALTER TABLE "members" ADD COLUMN "weekly_target_minutes" INTEGER,
ADD CONSTRAINT "members_weekly_target_minutes_check" CHECK ("weekly_target_minutes" BETWEEN 0 AND 10080);
