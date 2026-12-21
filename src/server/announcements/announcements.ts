import { prisma } from "@/src/server/db/client";

/**
 * One-off, person-addressed announcements: a feature handed over as a present to the person it was
 * built for. Each plays once, on that person's next visit to the dashboard, and can be replayed
 * from Help as often as anyone likes.
 *
 * "Seen" is an audit row rather than a table of its own. It is rare, written once per person, and
 * the audit log is already where "who did what when" lives, so no migration is needed for it.
 */
export const ANNOUNCEMENTS = {
  /** The sick-note collection, wrapped with a red bow for Kitti, who asked for it. */
  "sick-notes-2026": {
    recipients: ["kitti@rolloutit.net"],
    adminOnly: true,
  },
} as const satisfies Record<string, { recipients: readonly string[]; adminOnly: boolean }>;

export type AnnouncementKey = keyof typeof ANNOUNCEMENTS;

export const ANNOUNCEMENT_KEYS = Object.keys(ANNOUNCEMENTS) as [
  AnnouncementKey,
  ...AnnouncementKey[],
];

const SEEN_ACTION = "announcement.seen";
const TARGET_TYPE = "announcement";

type AnnouncementMember = { id: string; email: string; role: "ADMIN" | "MEMBER" };

/** Whether the announcement is addressed to this member at all, seen or not. */
export function isAnnouncementRecipient(key: AnnouncementKey, member: AnnouncementMember) {
  const announcement = ANNOUNCEMENTS[key];
  if (announcement.adminOnly && member.role !== "ADMIN") return false;
  const email = member.email.trim().toLowerCase();
  return announcement.recipients.some((recipient) => recipient === email);
}

/** True while the announcement is addressed to the member and they have not seen it yet. */
export async function shouldShowAnnouncement(key: AnnouncementKey, member: AnnouncementMember) {
  if (!isAnnouncementRecipient(key, member)) return false;
  const seen = await prisma.auditLog.findFirst({
    where: {
      action: SEEN_ACTION,
      targetType: TARGET_TYPE,
      targetId: key,
      actorMemberId: member.id,
    },
    select: { id: true },
  });
  return seen === null;
}

/**
 * Records that the member has seen the announcement. Idempotent: a second call (a double mount, a
 * second tab) finds the first row and writes nothing, and a member it is not addressed to writes
 * nothing either, so a replay from Help never leaves a trace.
 */
export async function markAnnouncementSeen(input: {
  key: AnnouncementKey;
  member: AnnouncementMember;
  requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
}) {
  if (!(await shouldShowAnnouncement(input.key, input.member))) return false;
  await prisma.auditLog.create({
    data: {
      actorMemberId: input.member.id,
      action: SEEN_ACTION,
      targetType: TARGET_TYPE,
      targetId: input.key,
      channel: "WEB",
      ...input.requestMetadata,
    },
  });
  return true;
}
