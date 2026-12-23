import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";

import { listMembersDueForAnonymization } from "./anonymization-due";
import { MemberLifecycleError, softDeleteMember, type MemberLifecycleInput } from "./lifecycle";

/**
 * Members nobody has seen for a year, offered to the admins for archiving. Nothing here archives
 * anyone by itself: the monthly digest and `/admin/people/inactive` only list them, and an admin
 * archives, or snoozes the question for a year.
 *
 * A sign of life is any of: hours, a running timer, a sign-in, an action of theirs in the audit log
 * or on a timesheet, an API token used, or leave, whoever recorded it. Being invited,
 * restored or reactivated within the year counts too, or a member brought back would be on the next
 * list; so does being added, for someone who has not logged any hours yet. Archived members are not listed; deactivated and never activated ones are.
 */

export const INACTIVE_AFTER_MONTHS = 12;
export const INACTIVITY_SNOOZE_MONTHS = 12;

const BROUGHT_BACK_ACTIONS = [
  "member.restored",
  "member.reactivated",
  // Renews the old invitation, so its own date does not show it.
  "member.invitation_resent",
];

export type InactiveMember = {
  id: string;
  name: string;
  email: string;
  profile: "EMPLOYEE" | "CONTRACTOR";
  status: "INVITED" | "ACTIVE" | "INACTIVE" | "DELETED";
  /** The day of the last logged hours, `YYYY-MM-DD`; null for someone who never logged any. */
  lastEntryDate: string | null;
  lastProjectName: string | null;
  addedOn: string;
  /** Whole months since the last logged hours, or since the member was added. */
  months: number;
  /** Still employed on paper: a work schedule that has not ended. */
  openSchedule: boolean;
  /** Timesheets not yet paid, so somebody still has something to do with them. */
  openTimesheets: number;
  /** Set only while the snooze is running. */
  snoozedUntil: string | null;
  snoozedByName: string | null;
};

export type InactiveMemberErrorCode = "notInactive" | "openSchedule" | "openTimesheets";

export class InactiveMemberError extends Error {
  constructor(readonly code: InactiveMemberErrorCode) {
    super(`This member cannot be archived as inactive: ${code}.`);
    this.name = "InactiveMemberError";
  }
}

/** Longest unseen first. `today` is the reader's calendar day. */
export async function listInactiveMembers(input: {
  today: string;
  memberId?: string;
}): Promise<InactiveMember[]> {
  const today = parseDateOnly(input.today);
  const since = parseDateOnly(shiftMonths(input.today, -INACTIVE_AFTER_MONTHS));

  const members = await prisma.member.findMany({
    where: { ...(input.memberId ? { id: input.memberId } : {}), ...noSignOfLifeSince(since) },
    select: {
      id: true,
      displayName: true,
      email: true,
      currentProfile: true,
      status: true,
      createdAt: true,
      inactivitySnoozedUntil: true,
      inactivitySnoozedBy: { select: { displayName: true } },
      timeEntries: {
        where: { deletedAt: null },
        orderBy: [{ localDate: "desc" }, { createdAt: "desc" }],
        take: 1,
        select: { localDate: true, project: { select: { name: true } } },
      },
      employmentSchedules: {
        where: { OR: [{ validTo: null }, { validTo: { gte: today } }] },
        take: 1,
        select: { id: true },
      },
      _count: { select: { timesheets: { where: { status: { not: "PAID" } } } } },
    },
  });
  if (members.length === 0) return [];

  const broughtBack = await prisma.auditLog.findMany({
    where: {
      targetType: "member",
      targetId: { in: members.map(({ id }) => id) },
      action: { in: BROUGHT_BACK_ACTIONS },
      createdAt: { gte: since },
    },
    select: { targetId: true },
  });
  const broughtBackIds = new Set(broughtBack.map(({ targetId }) => targetId));

  return members
    .filter(({ id }) => !broughtBackIds.has(id))
    .map((member) => {
      const last = member.timeEntries[0];
      const lastEntryDate = last ? formatDateOnly(last.localDate) : null;
      const addedOn = formatDateOnly(member.createdAt);
      const snoozed =
        member.inactivitySnoozedUntil !== null && member.inactivitySnoozedUntil > today;
      return {
        id: member.id,
        name: member.displayName,
        email: member.email,
        profile: member.currentProfile,
        status: member.status,
        lastEntryDate,
        lastProjectName: last?.project.name ?? null,
        addedOn,
        months: monthsBetween(lastEntryDate ?? addedOn, input.today),
        openSchedule: member.employmentSchedules.length > 0,
        openTimesheets: member._count.timesheets,
        snoozedUntil:
          snoozed && member.inactivitySnoozedUntil
            ? formatDateOnly(member.inactivitySnoozedUntil)
            : null,
        snoozedByName: snoozed ? (member.inactivitySnoozedBy?.displayName ?? null) : null,
      };
    })
    .sort((a, b) => b.months - a.months || a.name.localeCompare(b.name));
}

function noSignOfLifeSince(since: Date): Prisma.MemberWhereInput {
  return {
    deletedAt: null,
    runningTimer: { is: null },
    timeEntries: { none: { deletedAt: null, localDate: { gte: since } } },
    leaves: { none: { deletedAt: null, endDate: { gte: since } } },
    auditLogs: { none: { createdAt: { gte: since } } },
    timesheetEvents: { none: { createdAt: { gte: since } } },
    apiTokens: { none: { lastUsedAt: { gte: since } } },
    invitations: { none: { createdAt: { gte: since } } },
    AND: [
      // A new member has had no time to log hours. One added with older hours already has some.
      { OR: [{ createdAt: { lt: since } }, { timeEntries: { some: { deletedAt: null } } }] },
      { OR: [{ activatedAt: null }, { activatedAt: { lt: since } }] },
      { OR: [{ lastSignInAt: null }, { lastSignInAt: { lt: since } }] },
      // A session kept alive for months has an old sign-in and a recent refresh.
      {
        OR: [
          { authUserId: null },
          { authUser: { is: { sessions: { none: { updatedAt: { gte: since } } } } } },
        ],
      },
    ],
  };
}

/**
 * Archives a member from the inactive list. The list the admin is looking at may be old, so the
 * member has to be on it still, with nothing left open.
 */
export async function archiveInactiveMember(input: MemberLifecycleInput & { today: string }) {
  const [member] = await listInactiveMembers({ today: input.today, memberId: input.memberId });
  if (!member) throw new InactiveMemberError("notInactive");
  if (member.openSchedule) throw new InactiveMemberError("openSchedule");
  if (member.openTimesheets > 0) throw new InactiveMemberError("openTimesheets");

  return softDeleteMember({ memberId: input.memberId, actorMemberId: input.actorMemberId });
}

/**
 * Keeps a member out of every admin's digest for a year, or ends that early. For an archived member
 * the question is whether to anonymize them, so they have to be on that list.
 */
export async function setInactivitySnooze(
  input: MemberLifecycleInput & { today: string; snooze: boolean },
) {
  const until = input.snooze ? shiftMonths(input.today, INACTIVITY_SNOOZE_MONTHS) : null;

  return prisma.$transaction(async (tx) => {
    const member = await tx.member.findUnique({
      where: { id: input.memberId },
      select: { id: true, displayName: true, deletedAt: true, inactivitySnoozedUntil: true },
    });
    if (!member) throw new MemberLifecycleError("Member does not exist.");
    if (member.deletedAt) {
      const [due] = await listMembersDueForAnonymization({
        today: input.today,
        memberId: member.id,
      });
      if (!due) throw new InactiveMemberError("notInactive");
    }

    await tx.member.update({
      where: { id: member.id },
      data: {
        inactivitySnoozedUntil: until ? parseDateOnly(until) : null,
        inactivitySnoozedByMemberId: until ? input.actorMemberId : null,
      },
    });
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: input.snooze ? "member.inactivity_snoozed" : "member.inactivity_snooze_ended",
        targetType: "member",
        targetId: member.id,
        before: {
          snoozedUntil: member.inactivitySnoozedUntil
            ? formatDateOnly(member.inactivitySnoozedUntil)
            : null,
        },
        after: { snoozedUntil: until },
      },
    });
    return { name: member.displayName, snoozedUntil: until };
  });
}

/** The same day `months` later, or the month's last day when it has no such day. */
export function shiftMonths(date: string, months: number) {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return formatDateOnly(new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))));
}

/** Whole months from one day to a later one. */
export function monthsBetween(from: string, to: string) {
  const [fromYear = 0, fromMonth = 0, fromDay = 0] = from.split("-").map(Number);
  const [toYear = 0, toMonth = 0, toDay = 0] = to.split("-").map(Number);
  const months = (toYear - fromYear) * 12 + toMonth - fromMonth - (toDay < fromDay ? 1 : 0);
  return Math.max(0, months);
}
