import { countLeaveWorkdays, type LeaveRange } from "@/src/lib/leave-days";
import type { SchedulePeriod } from "@/src/lib/work-schedules";
import { listSchedulePeriods } from "@/src/server/attendance/schedules";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import type { LeaveType } from "@/src/server/db/generated/enums";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";
import { lockMemberRow } from "@/src/server/time-tracking/leave-guard";

import { getHolidayCoverage } from "./holidays";
import {
  ALLOWANCE_FIRST_YEAR,
  checkAllowance,
  LeaveError,
  type AllowanceOverage,
} from "./leave-rules";

/**
 * Yearly vacation allowance. One number per employee and year, in half days; no row means "not
 * set". Only vacation counts, each year is charged with its own dates, and every live leave of the
 * year counts, past and future. Remaining may go negative: lowering an allowance deletes nothing.
 */

export const ALLOWANCE_NOTE_MAX_LENGTH = 500;
/** A generous ceiling that still catches a typo such as 250 days. */
export const ALLOWANCE_MAX_HALF_DAYS = 2 * 100;

export type AllowanceWarning = { code: "ALLOWANCE_UNSET" | "HOLIDAYS_UNAVAILABLE"; year: number };

export type AllowanceSummary = {
  memberId: string;
  year: number;
  /** `null` when no allowance is set for the year. */
  allowanceHalfDays: number | null;
  note: string | null;
  usedHalfDays: number;
  plannedHalfDays: number;
  /** `null` when no allowance is set. */
  remainingHalfDays: number | null;
  /** The year's holidays are not known, so the counts may be too high. */
  holidaysUnknown: boolean;
};

type Client = Prisma.TransactionClient | typeof prisma;

export class AllowanceError extends Error {
  readonly code: "INVALID_ALLOWANCE" | "EMPLOYEE_REQUIRED";

  constructor(message: string, code: AllowanceError["code"]) {
    super(message);
    this.name = "AllowanceError";
    this.code = code;
  }
}

function yearRange(year: number) {
  return { start: `${year}-01-01`, end: `${year}-12-31` };
}

/** The holidays and whether they are known, for each given year. Read before any transaction. */
export async function loadYearHolidays(years: Iterable<number>) {
  const result = new Map<number, { dates: string[]; known: boolean }>();
  await Promise.all(
    [...new Set(years)].map(async (year) => {
      const { start, end } = yearRange(year);
      const coverage = await getHolidayCoverage(start, end);
      result.set(year, {
        dates: coverage.holidays.map(({ date }) => date),
        known: coverage.missingYears.length === 0,
      });
    }),
  );
  return result;
}

/** Vacation half days a leave charges to one year. */
function halfDaysInYear(
  leave: LeaveRange,
  year: number,
  schedule: readonly SchedulePeriod[],
  holidayDates: readonly string[],
) {
  const { start, end } = yearRange(year);
  if (leave.endDate < start || leave.startDate > end) return 0;
  const count = countLeaveWorkdays({
    ...leave,
    startDate: leave.startDate < start ? start : leave.startDate,
    endDate: leave.endDate > end ? end : leave.endDate,
    schedule,
    holidayDates,
  });
  return Math.round(count.workdays * 2);
}

/** The years a range touches. */
export function yearsOf(range: { startDate: string; endDate: string }) {
  const first = Number.parseInt(range.startDate.slice(0, 4), 10);
  const last = Number.parseInt(range.endDate.slice(0, 4), 10);
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

/**
 * Checks a vacation against the allowance of every enforced year it touches, inside the leave
 * write's transaction and after its member lock, so two tabs cannot both fit.
 *
 * - An employee going over is refused (`OVER_ALLOWANCE`).
 * - An admin going over is refused with `OVER_ALLOWANCE_CONFIRM` until the request carries the
 *   overage the admin confirmed, and again if the real overage turned out larger.
 * - An unset allowance or unknown holidays never block; they come back as warnings.
 */
export async function assessLeaveAllowance(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    leave: LeaveRange & { type: LeaveType };
    excludeLeaveId?: string;
    schedule: readonly SchedulePeriod[];
    holidaysByYear: Map<number, { dates: string[]; known: boolean }>;
    actorIsAdmin: boolean;
    confirmedOverage?: readonly AllowanceOverage[] | null;
  },
): Promise<{ warnings: AllowanceWarning[]; overages: AllowanceOverage[] }> {
  const warnings: AllowanceWarning[] = [];
  const overages: AllowanceOverage[] = [];
  if (input.leave.type !== "VACATION") return { warnings, overages };

  const years = yearsOf(input.leave).filter((year) => year >= ALLOWANCE_FIRST_YEAR);
  if (years.length === 0) return { warnings, overages };

  const [allowances, others] = await Promise.all([
    tx.leaveAllowance.findMany({
      where: { memberId: input.memberId, year: { in: years } },
      select: { year: true, halfDays: true },
    }),
    tx.leave.findMany({
      where: {
        memberId: input.memberId,
        deletedAt: null,
        type: "VACATION",
        ...(input.excludeLeaveId ? { id: { not: input.excludeLeaveId } } : {}),
        startDate: { lte: parseDateOnly(`${years.at(-1)}-12-31`) },
        endDate: { gte: parseDateOnly(`${years[0]}-01-01`) },
      },
      select: { startDate: true, endDate: true, dayPart: true },
    }),
  ]);
  const allowanceByYear = new Map(allowances.map((row) => [row.year, row.halfDays]));

  for (const year of years) {
    const holidays = input.holidaysByYear.get(year) ?? { dates: [], known: false };
    const requestedHalfDays = halfDaysInYear(input.leave, year, input.schedule, holidays.dates);
    const bookedHalfDays = others.reduce(
      (sum, other) =>
        sum +
        halfDaysInYear(
          {
            startDate: formatDateOnly(other.startDate),
            endDate: formatDateOnly(other.endDate),
            dayPart: other.dayPart,
          },
          year,
          input.schedule,
          holidays.dates,
        ),
      0,
    );
    const result = checkAllowance({
      allowanceHalfDays: allowanceByYear.get(year) ?? null,
      bookedHalfDays,
      requestedHalfDays,
      holidaysKnown: holidays.known,
    });

    if (result.kind === "unset") warnings.push({ code: "ALLOWANCE_UNSET", year });
    if (result.kind === "unverifiable") warnings.push({ code: "HOLIDAYS_UNAVAILABLE", year });
    if (result.kind === "over") overages.push({ year, halfDays: result.halfDays });
  }

  if (overages.length > 0) {
    if (!input.actorIsAdmin) {
      throw new LeaveError("This leave does not fit the allowance.", "OVER_ALLOWANCE", overages);
    }
    const confirmed = new Map(
      (input.confirmedOverage ?? []).map((item) => [item.year, item.halfDays]),
    );
    const unconfirmed = overages.some(
      (overage) => overage.halfDays > (confirmed.get(overage.year) ?? 0),
    );
    if (unconfirmed) {
      throw new LeaveError(
        "This leave goes over the allowance; confirm to record it anyway.",
        "OVER_ALLOWANCE_CONFIRM",
        overages,
      );
    }
  }

  return { warnings, overages };
}

/** Used, planned and remaining for each member in one year. `today` splits used from planned. */
export async function getAllowanceSummaries(input: {
  memberIds: readonly string[];
  year: number;
  today: string;
}): Promise<AllowanceSummary[]> {
  if (input.memberIds.length === 0) return [];
  const { start, end } = yearRange(input.year);

  const [holidays, schedules, allowances, leaves] = await Promise.all([
    loadYearHolidays([input.year]),
    listSchedulePeriods(input.memberIds),
    prisma.leaveAllowance.findMany({
      where: { memberId: { in: [...input.memberIds] }, year: input.year },
      select: { memberId: true, halfDays: true, note: true },
    }),
    prisma.leave.findMany({
      where: {
        memberId: { in: [...input.memberIds] },
        deletedAt: null,
        type: "VACATION",
        startDate: { lte: parseDateOnly(end) },
        endDate: { gte: parseDateOnly(start) },
      },
      select: { memberId: true, startDate: true, endDate: true, dayPart: true },
    }),
  ]);
  const yearHolidays = holidays.get(input.year) ?? { dates: [], known: false };
  const allowanceByMember = new Map(allowances.map((row) => [row.memberId, row]));
  const yesterdayLimit = input.today;

  return input.memberIds.map((memberId) => {
    const schedule = schedules.get(memberId) ?? [];
    let usedHalfDays = 0;
    let plannedHalfDays = 0;

    for (const leave of leaves) {
      if (leave.memberId !== memberId) continue;
      const range = {
        startDate: formatDateOnly(leave.startDate),
        endDate: formatDateOnly(leave.endDate),
        dayPart: leave.dayPart,
      };
      // Days up to today are used, the rest planned; a leave spanning today is split.
      const pastEnd = range.endDate <= yesterdayLimit ? range.endDate : yesterdayLimit;
      if (range.startDate <= pastEnd) {
        usedHalfDays += halfDaysInYear(
          { ...range, endDate: pastEnd },
          input.year,
          schedule,
          yearHolidays.dates,
        );
      }
      if (range.endDate > yesterdayLimit) {
        const futureStart =
          range.startDate > yesterdayLimit ? range.startDate : nextDay(input.today);
        plannedHalfDays += halfDaysInYear(
          { ...range, startDate: futureStart },
          input.year,
          schedule,
          yearHolidays.dates,
        );
      }
    }

    const allowance = allowanceByMember.get(memberId);
    const allowanceHalfDays = allowance?.halfDays ?? null;

    return {
      memberId,
      year: input.year,
      allowanceHalfDays,
      note: allowance?.note ?? null,
      usedHalfDays,
      plannedHalfDays,
      remainingHalfDays:
        allowanceHalfDays === null ? null : allowanceHalfDays - usedHalfDays - plannedHalfDays,
      holidaysUnknown: !yearHolidays.known,
    };
  });
}

function nextDay(date: string) {
  const next = new Date(`${date}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

export function assertAllowanceInput(input: {
  year: number;
  halfDays: number;
  note: string | null;
}) {
  if (!Number.isInteger(input.year) || input.year < 2000 || input.year > 2100) {
    throw new AllowanceError("Choose a valid year.", "INVALID_ALLOWANCE");
  }
  if (
    !Number.isInteger(input.halfDays) ||
    input.halfDays < 0 ||
    input.halfDays > ALLOWANCE_MAX_HALF_DAYS
  ) {
    throw new AllowanceError("Enter 0 to 100 days in half-day steps.", "INVALID_ALLOWANCE");
  }
  if (input.note && input.note.length > ALLOWANCE_NOTE_MAX_LENGTH) {
    throw new AllowanceError("The note is too long.", "INVALID_ALLOWANCE");
  }
}

/** Writes an allowance inside a caller's transaction (the invite, the member drawer). */
export async function writeLeaveAllowance(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    year: number;
    halfDays: number;
    note: string | null;
    actorMemberId: string;
    now: Date;
    requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
  },
) {
  assertAllowanceInput(input);
  const before = await tx.leaveAllowance.findUnique({
    where: { memberId_year: { memberId: input.memberId, year: input.year } },
    select: { halfDays: true, note: true },
  });

  await tx.leaveAllowance.upsert({
    where: { memberId_year: { memberId: input.memberId, year: input.year } },
    create: {
      memberId: input.memberId,
      year: input.year,
      halfDays: input.halfDays,
      note: input.note,
      createdByMemberId: input.actorMemberId,
      updatedByMemberId: input.actorMemberId,
      createdAt: input.now,
      updatedAt: input.now,
    },
    update: {
      halfDays: input.halfDays,
      note: input.note,
      updatedByMemberId: input.actorMemberId,
      updatedAt: input.now,
    },
  });

  await tx.auditLog.create({
    data: {
      actorMemberId: input.actorMemberId,
      action: "leave_allowance.set",
      targetType: "member",
      targetId: input.memberId,
      before: before ? { year: input.year, ...before } : undefined,
      after: { year: input.year, halfDays: input.halfDays, note: input.note },
      ...input.requestMetadata,
      createdAt: input.now,
    },
  });
}

/** An admin setting someone's allowance for a year. Employees only. */
export async function setLeaveAllowance(
  input: {
    memberId: string;
    year: number;
    halfDays: number;
    note: string | null;
    actorMemberId: string;
    requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
  },
  deps: { now?: Date } = {},
) {
  assertAllowanceInput(input);
  const now = deps.now ?? new Date();

  await prisma.$transaction(async (tx) => {
    await lockMemberRow(tx, input.memberId);
    const member = await tx.member.findFirst({
      where: { id: input.memberId, deletedAt: null, status: { not: "DELETED" } },
      select: { currentProfile: true },
    });
    if (member?.currentProfile !== "EMPLOYEE") {
      throw new AllowanceError("Only employees have a leave allowance.", "EMPLOYEE_REQUIRED");
    }
    await writeLeaveAllowance(tx, { ...input, now });
  });
}

/** Every allowance of one member, newest year first, for the member drawer. */
export async function listMemberAllowances(memberId: string, client: Client = prisma) {
  return client.leaveAllowance.findMany({
    where: { memberId },
    orderBy: { year: "desc" },
    select: { year: true, halfDays: true, note: true },
  });
}
