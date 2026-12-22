import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import type { TimeReopeningSource } from "@/src/server/db/generated/enums";

import { formatDateOnly, getMonthStart, normalizeDateOnly } from "./dates";
import {
  getReopeningRange,
  getTimeLockStartsAt,
  isDatePastCutoff,
  isExemptFromTimeLock,
  TIME_REOPENING_DURATION_MS,
} from "./time-lock";

/**
 * Reopening closed time (`docs/weekly-time-lock.md`, "Reopening").
 *
 * An admin reopens one member's week, or one calendar month's dates, for 24 hours with a reason. A
 * timesheet rejection opens the rejected month the same way, in the rejection's own transaction.
 * Both write one `time_reopenings` row and one `time.reopened` audit row; the notification
 * dispatcher turns the audit row into a notification for the member and every admin. Nothing ever
 * closes a reopening: the window simply ends at `closesAt`.
 *
 * Authorization is the caller's: the server action admits admins only.
 */

export const DEFAULT_REOPENING_REASON = {
  hu: "Órakorrekció céljából",
  en: "For time correction",
} as const;

export type TimeReopeningScope =
  { kind: "week"; weekStart: Date } | { kind: "month"; monthStart: Date };

export type TimeReopeningErrorCode =
  "MEMBER_NOT_FOUND" | "REASON_REQUIRED" | "NOTHING_CLOSED" | "MONTH_SUBMITTED";

export class TimeReopeningError extends Error {
  readonly code: TimeReopeningErrorCode;

  constructor(message: string, code: TimeReopeningErrorCode) {
    super(message);
    this.name = "TimeReopeningError";
    this.code = code;
  }
}

export type TimeReopeningView = {
  id: string;
  fromDate: string;
  toDate: string;
  source: TimeReopeningSource;
  reason: string;
  openedAt: string;
  closesAt: string;
  openedByName: string;
};

type RequestMetadata = {
  requestId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
};

export async function reopenMemberTime(input: {
  actorMemberId: string;
  memberId: string;
  scope: TimeReopeningScope;
  reason: string;
  now?: Date;
  requestMetadata?: RequestMetadata;
}) {
  const now = input.now ?? new Date();
  const reason = input.reason.trim();
  if (!reason) {
    throw new TimeReopeningError("A reason is required.", "REASON_REQUIRED");
  }

  const range = getReopeningRange(
    input.scope.kind === "week"
      ? { kind: "week", weekStart: normalizeDateOnly(input.scope.weekStart) }
      : { kind: "month", monthStart: getMonthStart(normalizeDateOnly(input.scope.monthStart)) },
  );

  if (!isDatePastCutoff(range.fromDate, now)) {
    throw new TimeReopeningError("Nothing in this period is closed yet.", "NOTHING_CLOSED");
  }

  return prisma.$transaction(async (tx) => {
    const member = await tx.member.findFirst({
      where: { id: input.memberId, deletedAt: null, status: { in: ["ACTIVE", "INACTIVE"] } },
      select: { id: true },
    });
    if (!member) throw new TimeReopeningError("Member not found.", "MEMBER_NOT_FOUND");

    if (input.scope.kind === "month") {
      // A submitted month is closed by its timesheet, which a reopening cannot override; the way
      // in is rejecting the timesheet, which opens the month by itself.
      const submitted = await tx.periodLock.findFirst({
        where: { memberId: member.id, periodStart: range.fromDate, unlockedAt: null },
        select: { id: true },
      });
      if (submitted) {
        throw new TimeReopeningError(
          "This month's timesheet is submitted. Reject it to open the month.",
          "MONTH_SUBMITTED",
        );
      }
    }

    return createTimeReopening(tx, {
      memberId: member.id,
      actorMemberId: input.actorMemberId,
      fromDate: range.fromDate,
      toDate: range.toDate,
      source: "ADMIN",
      reason,
      now,
      requestMetadata: input.requestMetadata,
    });
  });
}

/**
 * Opens a rejected timesheet's month for 24 hours, inside the rejection's transaction. Nothing is
 * written when no date of the month is closed yet, or when the timesheet is an admin's — the month
 * is then open on its own.
 */
export async function openRejectedTimesheetMonth(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    timesheetId: string;
    periodStart: Date;
    actorMemberId: string;
    reason: string;
    now: Date;
    requestMetadata?: RequestMetadata;
  },
) {
  const range = getReopeningRange({ kind: "month", monthStart: input.periodStart });
  if (!isDatePastCutoff(range.fromDate, input.now)) return null;

  const member = await tx.member.findFirst({
    where: { id: input.memberId },
    select: { role: true },
  });
  if (member && isExemptFromTimeLock(member.role)) return null;

  return createTimeReopening(tx, {
    memberId: input.memberId,
    actorMemberId: input.actorMemberId,
    fromDate: range.fromDate,
    toDate: range.toDate,
    source: "TIMESHEET_REJECTION",
    timesheetId: input.timesheetId,
    reason: input.reason.trim() || DEFAULT_REOPENING_REASON.en,
    now: input.now,
    requestMetadata: input.requestMetadata,
  });
}

async function createTimeReopening(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    actorMemberId: string;
    fromDate: Date;
    toDate: Date;
    source: TimeReopeningSource;
    timesheetId?: string;
    reason: string;
    now: Date;
    requestMetadata?: RequestMetadata;
  },
) {
  const closesAt = new Date(input.now.getTime() + TIME_REOPENING_DURATION_MS);
  const reopening = await tx.timeReopening.create({
    data: {
      memberId: input.memberId,
      fromDate: input.fromDate,
      toDate: input.toDate,
      source: input.source,
      timesheetId: input.timesheetId ?? null,
      reason: input.reason,
      openedAt: input.now,
      closesAt,
      openedByMemberId: input.actorMemberId,
    },
    select: { id: true },
  });

  await tx.auditLog.create({
    data: {
      actorMemberId: input.actorMemberId,
      action: "time.reopened",
      targetType: "time_reopening",
      targetId: reopening.id,
      after: {
        memberId: input.memberId,
        fromDate: formatDateOnly(input.fromDate),
        toDate: formatDateOnly(input.toDate),
        source: input.source,
        timesheetId: input.timesheetId ?? null,
        reason: input.reason,
        closesAt: closesAt.toISOString(),
      },
      ...input.requestMetadata,
    },
  });

  return { id: reopening.id, closesAt };
}

/**
 * The member's reopenings that are still live, soonest-closing first. Empty without a query while
 * the lock is switched off, when a reopening could change nothing.
 */
export async function listLiveTimeReopenings(input: {
  memberId: string;
  now?: Date;
}): Promise<TimeReopeningView[]> {
  if (!getTimeLockStartsAt()) return [];
  const now = input.now ?? new Date();
  const rows = await prisma.timeReopening.findMany({
    where: { memberId: input.memberId, openedAt: { lte: now }, closesAt: { gt: now } },
    orderBy: { closesAt: "asc" },
    select: {
      id: true,
      fromDate: true,
      toDate: true,
      source: true,
      reason: true,
      openedAt: true,
      closesAt: true,
      openedBy: { select: { displayName: true } },
    },
  });

  return rows.map((row): TimeReopeningView => ({
    id: row.id,
    fromDate: formatDateOnly(row.fromDate),
    toDate: formatDateOnly(row.toDate),
    source: row.source,
    reason: row.reason,
    openedAt: row.openedAt.toISOString(),
    closesAt: row.closesAt.toISOString(),
    openedByName: row.openedBy.displayName,
  }));
}

/** Whether the lock is running at all; the admin UI hides the reopen form while it is not. */
export function isTimeLockActive(now: Date = new Date()) {
  const startsAt = getTimeLockStartsAt();
  return startsAt !== null && now >= startsAt;
}
