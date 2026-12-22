import { prisma } from "@/src/server/db/client";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";
import { lockMemberRow } from "@/src/server/time-tracking/leave-guard";
import { schedulePeriodOn } from "@/src/lib/work-schedules";
import { getPublicHolidaysInRange } from "@/src/server/leave/holidays";

import { ATTENDANCE_MIN_YEAR, type AttendanceRequestMetadata } from "./attendance";
import { correctionConflict } from "./attendance-month";
import { getSchedulePeriods } from "./schedules";

/**
 * An admin's correction of one employee's hours on one day of the attendance record, and taking it
 * back. Admin-only; authorization is the caller's. The record reads the row through
 * `loadAttendanceMonths`, so a correction shows up in the table, the xlsx and the
 * change-since-last-look banner like any other change to the record.
 */

export type AttendanceOverrideErrorCode =
  "INVALID_DATE" | "INVALID_TIME" | "NOT_EMPLOYED" | "ON_LEAVE" | "LEAVE_HALF" | "NOT_FOUND";

export class AttendanceOverrideError extends Error {
  constructor(
    message: string,
    readonly code: AttendanceOverrideErrorCode,
  ) {
    super(message);
    this.name = "AttendanceOverrideError";
  }
}

type ActorInput = {
  actorMemberId: string;
  requestMetadata?: AttendanceRequestMetadata;
  now?: Date;
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function assertDate(date: string) {
  const year = Number.parseInt(date.slice(0, 4), 10);
  if (!DATE_PATTERN.test(date) || year < ATTENDANCE_MIN_YEAR || year > 2100) {
    throw new AttendanceOverrideError("Choose a valid date.", "INVALID_DATE");
  }
  try {
    if (formatDateOnly(parseDateOnly(date)) !== date) throw new Error("Not a calendar date.");
  } catch {
    throw new AttendanceOverrideError("Choose a valid date.", "INVALID_DATE");
  }
}

/** Minutes from midnight, start before end, within the day. */
export function assertOverrideTimes(start: number, end: number) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > 24 * 60 ||
    start >= end
  ) {
    throw new AttendanceOverrideError("The end must be after the start.", "INVALID_TIME");
  }
}

/**
 * Sets the hours worked on a day. Refused for a day the person is not employed, for a working day
 * a full-day leave (or a morning and an afternoon leave) already takes — there is nothing worked
 * to correct, and the leave is changed on the leave page — and, on a half-leave day, for hours that
 * run into the half on leave. The record applies the same rule (`correctionConflict`).
 */
export async function setAttendanceDayOverride(
  input: ActorInput & { memberId: string; date: string; start: number; end: number },
) {
  assertDate(input.date);
  assertOverrideTimes(input.start, input.end);
  const date = parseDateOnly(input.date);
  const now = input.now ?? new Date();
  // Outside the transaction: a year not cached yet is fetched over the network.
  const holiday = (await getPublicHolidaysInRange(input.date, input.date)).some(
    (entry) => entry.date === input.date && !entry.transferred,
  );

  return prisma.$transaction(async (tx) => {
    await lockMemberRow(tx, input.memberId);

    const periods = await getSchedulePeriods(input.memberId, tx);
    if (!schedulePeriodOn(periods, input.date)) {
      throw new AttendanceOverrideError("The person is not employed on this day.", "NOT_EMPLOYED");
    }

    const leaves = await tx.leave.findMany({
      where: {
        memberId: input.memberId,
        deletedAt: null,
        startDate: { lte: date },
        endDate: { gte: date },
      },
      select: { type: true, startDate: true, endDate: true, dayPart: true },
    });
    const conflict = correctionConflict({
      date: input.date,
      periods,
      holiday,
      leaves: leaves.map((leave) => ({
        memberId: input.memberId,
        type: leave.type,
        startDate: formatDateOnly(leave.startDate),
        endDate: formatDateOnly(leave.endDate),
        dayPart: leave.dayPart,
      })),
      start: input.start,
      end: input.end,
    });
    if (conflict === "LEAVE_DAY") {
      throw new AttendanceOverrideError("A leave covers the whole day.", "ON_LEAVE");
    }
    if (conflict === "LEAVE_HALF") {
      throw new AttendanceOverrideError("The hours overlap the half on leave.", "LEAVE_HALF");
    }

    const existing = await tx.attendanceDayOverride.findUnique({
      where: { memberId_date: { memberId: input.memberId, date } },
      select: { startMinute: true, endMinute: true },
    });
    const after = { date: input.date, start: input.start, end: input.end };

    await tx.attendanceDayOverride.upsert({
      where: { memberId_date: { memberId: input.memberId, date } },
      create: {
        memberId: input.memberId,
        date,
        startMinute: input.start,
        endMinute: input.end,
        createdByMemberId: input.actorMemberId,
        updatedByMemberId: input.actorMemberId,
      },
      update: {
        startMinute: input.start,
        endMinute: input.end,
        updatedByMemberId: input.actorMemberId,
      },
    });

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "attendance.day_corrected",
        targetType: "member",
        targetId: input.memberId,
        before: existing
          ? { date: input.date, start: existing.startMinute, end: existing.endMinute }
          : undefined,
        after,
        ...input.requestMetadata,
        createdAt: now,
      },
    });

    return after;
  });
}

/** Returns a day to the hours the schedule gives it. */
export async function clearAttendanceDayOverride(
  input: ActorInput & { memberId: string; date: string },
) {
  assertDate(input.date);
  const date = parseDateOnly(input.date);
  const now = input.now ?? new Date();

  await prisma.$transaction(async (tx) => {
    await lockMemberRow(tx, input.memberId);
    const existing = await tx.attendanceDayOverride.findUnique({
      where: { memberId_date: { memberId: input.memberId, date } },
      select: { id: true, startMinute: true, endMinute: true },
    });
    if (!existing) {
      throw new AttendanceOverrideError("This day has no correction.", "NOT_FOUND");
    }

    await tx.attendanceDayOverride.delete({ where: { id: existing.id } });
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "attendance.day_correction_removed",
        targetType: "member",
        targetId: input.memberId,
        before: { date: input.date, start: existing.startMinute, end: existing.endMinute },
        ...input.requestMetadata,
        createdAt: now,
      },
    });
  });
}
