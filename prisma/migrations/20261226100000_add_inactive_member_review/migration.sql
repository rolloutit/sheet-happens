-- The monthly digest of members nobody has seen for a year, and an admin's "do not ask about this
-- person until" answer to it.

-- AlterEnum
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'inactive_members_digest';

-- AlterTable
ALTER TABLE "members"
    ADD COLUMN "last_sign_in_at" TIMESTAMPTZ(6),
    ADD COLUMN "inactivity_snoozed_until" DATE,
    ADD COLUMN "inactivity_snoozed_by_member_id" UUID;

-- AddForeignKey
ALTER TABLE "members" ADD CONSTRAINT "members_inactivity_snoozed_by_member_id_fkey"
    FOREIGN KEY ("inactivity_snoozed_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Sign-ins were not recorded before; the sessions that still exist are the only trace of them.
UPDATE "members"
SET "last_sign_in_at" = "latest"."created_at"
FROM (SELECT "userId", max("createdAt") AS "created_at" FROM "session" GROUP BY "userId") AS "latest"
WHERE "latest"."userId" = "members"."auth_user_id";
