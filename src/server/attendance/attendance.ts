import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { getHolidayCoverage } from "@/src/server/leave/holidays";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";
import {
  buildAttendanceMonth,
  diffAttendanceMonths,
  hashAttendanceMonth,
  monthDates,
  type AttendanceChange,
  type AttendanceMonth,
} from "./attendance-month";
import { listSchedulePeriods } from "./schedules";

/**
 * The attendance record of one or more months of a year: loading the facts it is built from,
 * comparing it with what an admin last acknowledged, and moving that acknowledgement forward.
 * Admin-only; authorization is the caller's (server action or route handler).
 */

export type AttendanceRequestMetadata = { ipAddress?: string | null; userAgent?: string | null };

export const ATTENDANCE_MIN_YEAR = 2024;

export class AttendanceError extends Error {
  constructor(
    message: string,
    readonly code: "INVALID_PERIOD" | "HOLIDAYS_UNAVAILABLE" | "STALE",
  ) {
    super(message);
    this.name = "AttendanceError";
  }
}

/** A year and its months (1–12, unique, sorted); anything else is refused. */
export function parseAttendancePeriod(year: unknown, months: unknown) {
  const parsedYear = typeof year === "number" ? year : Number.parseInt(String(year ?? ""), 10);
  const rawMonths = Array.isArray(months)
    ? months
    : String(months ?? "")
        .split(",")
        .filter(Boolean);
  const parsedMonths = [
    ...new Set(rawMonths.map((month) => Number.parseInt(String(month), 10))),
  ].sort((a, b) => a - b);

  if (
    !Number.isInteger(parsedYear) ||
    parsedYear < ATTENDANCE_MIN_YEAR ||
    parsedYear > 2100 ||
    parsedMonths.length === 0 ||
    parsedMonths.some((month) => !Number.isInteger(month) || month < 1 || month > 12)
  ) {
    throw new AttendanceError("Choose a year and at least one month.", "INVALID_PERIOD");
  }

  return { year: parsedYear, months: parsedMonths };
}

export type LoadedAttendance = {
  year: number;
  months: AttendanceMonth[];
  /** Years whose public holidays were never fetched: the record would show no holidays there. */
  missingHolidayYears: number[];
};

/** Builds the record for the given months of one year from the live schedules, leave and holidays. */
export async function loadAttendanceMonths(input: {
  year: number;
  months: readonly number[];
}): Promise<LoadedAttendance> {
  const first = monthDates(input.year, Math.min(...input.months))[0]!;
  const lastMonth = monthDates(input.year, Math.max(...input.months));
  const last = lastMonth[lastMonth.length - 1]!;

  const periods = await prisma.employmentSchedule.findMany({
    where: {
      validFrom: { lte: parseDateOnly(last) },
      OR: [{ validTo: null }, { validTo: { gte: parseDateOnly(first) } }],
    },
    select: { memberId: true },
    distinct: ["memberId"],
  });
  const memberIds = periods.map(({ memberId }) => memberId);

  const [members, schedules, leaves, overrides, coverage] = await Promise.all([
    prisma.member.findMany({
      where: { id: { in: memberIds } },
      select: { id: true, firstName: true, lastName: true },
    }),
    listSchedulePeriods(memberIds),
    prisma.leave.findMany({
      where: {
        memberId: { in: memberIds },
        deletedAt: null,
        startDate: { lte: parseDateOnly(last) },
        endDate: { gte: parseDateOnly(first) },
      },
      select: { memberId: true, type: true, startDate: true, endDate: true, dayPart: true },
    }),
    prisma.attendanceDayOverride.findMany({
      where: {
        memberId: { in: memberIds },
        date: { gte: parseDateOnly(first), lte: parseDateOnly(last) },
      },
      select: { memberId: true, date: true, startMinute: true, endMinute: true },
    }),
    getHolidayCoverage(first, last),
  ]);

  // A transferred day off is the schedule's day off, not a public holiday.
  const holidays = new Set(
    coverage.holidays.filter(({ transferred }) => !transferred).map(({ date }) => date),
  );
  const leaveInputs = leaves.map((leave) => ({
    memberId: leave.memberId,
    type: leave.type,
    startDate: formatDateOnly(leave.startDate),
    endDate: formatDateOnly(leave.endDate),
    dayPart: leave.dayPart,
  }));

  return {
    year: input.year,
    months: input.months.map((month) =>
      buildAttendanceMonth({
        year: input.year,
        month,
        members,
        schedules,
        holidays,
        leaves: leaveInputs,
        overrides: overrides.map((override) => ({
          memberId: override.memberId,
          date: formatDateOnly(override.date),
          start: override.startMinute,
          end: override.endMinute,
        })),
      }),
    ),
    missingHolidayYears: coverage.missingYears,
  };
}

export type AttendanceMonthStatus = {
  month: AttendanceMonth;
  hash: string;
  acknowledged: {
    at: Date;
    byName: string;
    /** Whether the live record differs from what was acknowledged. */
    changed: boolean;
    changes: AttendanceChange[];
  } | null;
};

/** The record of each month with what changed since an admin last acknowledged or sent it. */
export async function getAttendanceOverview(input: { year: number; months: readonly number[] }) {
  const loaded = await loadAttendanceMonths(input);
  const snapshots = await prisma.attendanceMonthSnapshot.findMany({
    where: { year: input.year, month: { in: [...input.months] } },
    select: {
      month: true,
      payload: true,
      payloadHash: true,
      acknowledgedAt: true,
      acknowledgedBy: { select: { displayName: true } },
    },
  });
  const byMonth = new Map(snapshots.map((snapshot) => [snapshot.month, snapshot]));

  const months: AttendanceMonthStatus[] = loaded.months.map((month) => {
    const hash = hashAttendanceMonth(month);
    const snapshot = byMonth.get(month.month);
    if (!snapshot) return { month, hash, acknowledged: null };

    const changed = snapshot.payloadHash !== hash;
    return {
      month,
      hash,
      acknowledged: {
        at: snapshot.acknowledgedAt,
        byName: snapshot.acknowledgedBy.displayName,
        changed,
        changes: changed
          ? diffAttendanceMonths(snapshot.payload as unknown as AttendanceMonth, month)
          : [],
      },
    };
  });

  return { year: loaded.year, months, missingHolidayYears: loaded.missingHolidayYears };
}

/**
 * Moves a month's acknowledged record to the live one ("Láttam"). The caller passes the hash it
 * showed, so an admin cannot acknowledge a change that arrived after the page was rendered.
 */
export async function acknowledgeAttendanceMonth(input: {
  year: number;
  month: number;
  expectedHash: string;
  actorMemberId: string;
  requestMetadata?: AttendanceRequestMetadata;
  now?: Date;
}) {
  const { year, months } = parseAttendancePeriod(input.year, [input.month]);
  const loaded = await loadAttendanceMonths({ year, months });
  // Without the holiday calendar every holiday reads as a workday: storing that as "seen" would
  // record a wrong month and later blame the data for the difference.
  if (loaded.missingHolidayYears.length > 0) {
    throw new AttendanceError("The holiday calendar is not available.", "HOLIDAYS_UNAVAILABLE");
  }
  const month = loaded.months[0]!;
  const hash = hashAttendanceMonth(month);
  if (hash !== input.expectedHash) {
    throw new AttendanceError("The record changed since the page was loaded.", "STALE");
  }

  await saveAttendanceSnapshot(prisma, {
    month,
    hash,
    actorMemberId: input.actorMemberId,
    now: input.now ?? new Date(),
    action: "attendance.acknowledged",
    requestMetadata: input.requestMetadata,
  });

  return { hash };
}

/**
 * Stores a month as acknowledged and audits it under `action`. The send flow passes `null`: its own
 * `attendance_export.sent` row already records that the months moved forward.
 */
export async function saveAttendanceSnapshot(
  client: Prisma.TransactionClient | typeof prisma,
  input: {
    month: AttendanceMonth;
    hash: string;
    actorMemberId: string;
    now: Date;
    action: string | null;
    requestMetadata?: AttendanceRequestMetadata;
  },
) {
  const key = { year: input.month.year, month: input.month.month };
  const payload = input.month as unknown as Prisma.InputJsonValue;
  const data = {
    payload,
    payloadHash: input.hash,
    acknowledgedAt: input.now,
    acknowledgedByMemberId: input.actorMemberId,
  };

  await client.attendanceMonthSnapshot.upsert({
    where: { year_month: key },
    create: { ...key, ...data },
    update: data,
  });
  if (input.action === null) return;
  await client.auditLog.create({
    data: {
      actorMemberId: input.actorMemberId,
      action: input.action,
      targetType: "attendance",
      targetId: `${key.year}-${String(key.month).padStart(2, "0")}`,
      after: { ...key, payloadHash: input.hash },
      ...input.requestMetadata,
      createdAt: input.now,
    },
  });
}

/** A download is audited, but it does not acknowledge anything: it is a GET. */
export async function recordAttendanceDownload(input: {
  year: number;
  months: readonly number[];
  actorMemberId: string;
  requestMetadata?: AttendanceRequestMetadata;
}) {
  await prisma.auditLog.create({
    data: {
      actorMemberId: input.actorMemberId,
      action: "attendance.downloaded",
      targetType: "attendance",
      targetId: String(input.year),
      after: { year: input.year, months: [...input.months] },
      ...input.requestMetadata,
    },
  });
}
