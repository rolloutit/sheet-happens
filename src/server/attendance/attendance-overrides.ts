import { prisma } from "@/src/server/db/client";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";
import { lockMemberRow } from "@/src/server/time-tracking/leave-guard";
import { schedulePeriodOn } from "@/src/lib/work-schedules";

import { ATTENDANCE_MIN_YEAR, type AttendanceRequestMetadata } from "./attendance";
import { getSchedulePeriods } from "./schedules";

/**
 * An admin's correction of one employee's hours on one day of the attendance record, and taking it
 * back. Admin-only; authorization is the caller's. The record reads the row through
 * `loadAttendanceMonths`, so a correction shows up in the table, the xlsx and the
 * change-since-last-look banner like any other change to the record.
 */

export type AttendanceOverrideErrorCode =
  "INVALID_DATE" | "INVALID_TIME" | "NOT_EMPLOYED" | "ON_LEAVE" | "NOT_FOUND";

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
 * Sets the hours worked on a day. Refused for a day the person is not employed, and for a day a
 * full-day leave (or a morning and an afternoon leave) already covers: there is nothing worked to
 * correct, and the leave is changed on the leave page.
 */
export async function setAttendanceDayOverride(
  input: ActorInput & { memberId: string; date: string; start: number; end: number },
) {
  assertDate(input.date);
  assertOverrideTimes(input.start, input.end);
  const date = parseDateOnly(input.date);
  const now = input.now ?? new Date();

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
      select: { dayPart: true },
    });
    const parts = new Set(leaves.map((leave) => leave.dayPart));
    if (parts.has("FULL") || (parts.has("MORNING") && parts.has("AFTERNOON"))) {
      throw new AttendanceOverrideError("A leave covers the whole day.", "ON_LEAVE");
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
