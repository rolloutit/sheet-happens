-- Whether the client pays for the time. Everything logged so far counts as billable.

-- AlterTable
ALTER TABLE "time_entries" ADD COLUMN "billable" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "running_timers" ADD COLUMN "billable" BOOLEAN NOT NULL DEFAULT true;
