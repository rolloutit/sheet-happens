import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage/object-storage";

/**
 * Sign-in data and the profile picture: what a member needs only while they use the app. An archived
 * member loses both `ACCESS_DATA_RETENTION_DAYS` after archiving, by itself; everything else about
 * them stays until an admin anonymizes them (`anonymize.ts`). Restoring such a member finds no auth
 * user and sends a new invitation.
 */

export const ACCESS_DATA_RETENTION_DAYS = 90;

const JOB_NAME = "archived_access_data_purge";
const DAY_MS = 24 * 60 * 60 * 1000;
const TRANSACTION_TIMEOUT_MS = 30_000;
/** The storage client has no deadline of its own, and the member row is locked while it runs. */
const STORAGE_TIMEOUT_MS = 10_000;

type Client = Prisma.TransactionClient;

/** What the member row itself holds of it. Goes first: the row's link blocks deleting the user. */
export const CLEARED_ACCESS_FIELDS = {
  authUserId: null,
  avatarStorageBucket: null,
  avatarStorageKey: null,
  avatarContentType: null,
  avatarByteSize: null,
  avatarUpdatedAt: null,
} satisfies Prisma.MemberUncheckedUpdateInput;

/** `member` as it was before `CLEARED_ACCESS_FIELDS`; `emails` are the addresses links went to. */
export async function deleteAccessData(
  tx: Client,
  member: { id: string; authUserId: string | null; email: string },
  emails: readonly string[],
) {
  const apiTokens = await tx.apiToken.deleteMany({ where: { memberId: member.id } });
  await tx.passwordSignInLockout.deleteMany({ where: { memberId: member.id } });
  await tx.verification.deleteMany({
    where: {
      OR: [
        // The magic link keeps the address in a JSON value, a password reset the user id.
        ...emails.map((email) => ({
          value: { contains: `"${email}"`, mode: "insensitive" as const },
        })),
        ...(member.authUserId ? [{ value: member.authUserId }] : []),
      ],
    },
  });
  // Takes the sessions, passwords, passkeys, authenticators and app grants with it. Someone who
  // signed in from the invitation but never accepted it has a user no member is linked to.
  const users = await tx.user.deleteMany({
    where: {
      member: { is: null },
      OR: [
        ...(member.authUserId ? [{ id: member.authUserId }] : []),
        { email: { equals: member.email, mode: "insensitive" as const } },
      ],
    },
  });
  return { apiTokens: apiTokens.count, authUsers: users.count };
}

/**
 * Purges every member who is due, once a day: the day is claimed in `job_runs` before the work, so a
 * second instance or the next tick does nothing. A member who fails is logged, and is still due the
 * next day.
 */
export async function purgeArchivedAccessData(input: { now: Date; storage?: ObjectStorage }) {
  const idempotencyKey = `${JOB_NAME}:${input.now.toISOString().slice(0, 10)}`;
  const claimed = await prisma.jobRun.createMany({
    data: { jobName: JOB_NAME, idempotencyKey, startedAt: input.now, status: "RUNNING" },
    skipDuplicates: true,
  });
  if (claimed.count === 0) return null;

  let purged = 0;
  let failed = 0;
  let error: string | null = null;
  try {
    const cutoff = new Date(input.now.getTime() - ACCESS_DATA_RETENTION_DAYS * DAY_MS);
    for (const memberId of await listDue(prisma, cutoff)) {
      try {
        if (await purgeMember(memberId, cutoff, input.storage)) purged += 1;
      } catch (cause) {
        failed += 1;
        console.error(`[users] Purging the access data of member ${memberId} failed.`, cause);
      }
    }
    if (failed > 0) error = `${failed} member(s) could not be purged.`;
  } catch (cause) {
    error = "The members who are due could not be listed.";
    throw cause;
  } finally {
    await prisma.jobRun.update({
      where: { idempotencyKey },
      data: {
        status: error ? "FAILED" : "SUCCESS",
        finishedAt: new Date(),
        metadata: { purged, failed },
        error,
      },
    });
  }
  return { purged, failed };
}

/** Archived before `cutoff`, not anonymized, and with something left to delete. */
async function listDue(client: Client, cutoff: Date, memberId: string | null = null) {
  const rows = await client.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM members m
    WHERE m.deleted_at <= ${cutoff}
      AND m.anonymized_at IS NULL
      AND (${memberId}::uuid IS NULL OR m.id = ${memberId}::uuid)
      AND (
        m.auth_user_id IS NOT NULL
        OR m.avatar_storage_key IS NOT NULL
        OR EXISTS (SELECT 1 FROM api_tokens t WHERE t.member_id = m.id)
        OR EXISTS (
          SELECT 1 FROM "user" u
          WHERE lower(u.email) = lower(m.email::text)
            AND NOT EXISTS (SELECT 1 FROM members linked WHERE linked.auth_user_id = u.id)
        )
      )
    ORDER BY m.deleted_at`;
  return rows.map(({ id }) => id);
}

async function purgeMember(memberId: string, cutoff: Date, storage?: ObjectStorage) {
  return prisma.$transaction(
    async (tx) => {
      // A restore takes the same lock, so it either finished before the check or waits for the end.
      await tx.$queryRaw`SELECT id FROM members WHERE id = ${memberId}::uuid FOR UPDATE`;
      if ((await listDue(tx, cutoff, memberId)).length === 0) return false;

      const member = await tx.member.findUniqueOrThrow({
        where: { id: memberId },
        select: {
          id: true,
          authUserId: true,
          email: true,
          authUser: { select: { email: true } },
          avatarStorageBucket: true,
          avatarStorageKey: true,
        },
      });
      await tx.member.update({ where: { id: member.id }, data: CLEARED_ACCESS_FIELDS });
      const deleted = await deleteAccessData(
        tx,
        member,
        member.authUser ? [member.email, member.authUser.email] : [member.email],
      );
      await tx.auditLog.create({
        data: {
          action: "member.access_data_purged",
          targetType: "member",
          targetId: member.id,
          after: {
            retentionDays: ACCESS_DATA_RETENTION_DAYS,
            deletedAuthUser: deleted.authUsers > 0,
            deletedApiTokens: deleted.apiTokens,
            deletedAvatar: member.avatarStorageKey !== null,
          },
        },
      });

      // The file goes last, before the commit. If storage fails, everything rolls back and the row
      // still points to the file; if the commit fails, deleting the same key again is harmless.
      if (member.avatarStorageBucket && member.avatarStorageKey) {
        await withTimeout(
          (storage ?? getObjectStorage()).deleteObject({
            bucket: member.avatarStorageBucket,
            key: member.avatarStorageKey,
          }),
        );
      }
      return true;
    },
    { timeout: TRANSACTION_TIMEOUT_MS, maxWait: 10_000 },
  );
}

async function withTimeout(work: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Object storage did not answer in time.")),
      STORAGE_TIMEOUT_MS,
    );
  });
  try {
    await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
