/**
 * Day arithmetic for leave, on `YYYY-MM-DD` date values.
 *
 * Client-safe on purpose: the leave form shows the same workday count the server stores rules
 * against, so both import this one module rather than keeping two counters in step.
 *
 * A workday is a day the member's work schedule has a slot on (Monday to Friday for full time,
 * fewer for some part-time presets) minus the public holidays passed in. A Hungarian transferred
 * workday (a Saturday worked to bridge a holiday) comes with the schedule, see `scheduleSlotOn`.
 */

import { addUtcDays, toDateValue } from "./date-values";
import { isEmployedOn, scheduleSlotOn, type SchedulePeriod } from "./work-schedules";

/** The longest note a leave takes; the form's limit and the server's check share it. */
export const LEAVE_NOTE_MAX_LENGTH = 500;

export type LeaveDayPartValue = "FULL" | "MORNING" | "AFTERNOON";

export type LeaveRange = {
  startDate: string;
  endDate: string;
  dayPart: LeaveDayPartValue;
};

export function shiftDateValue(value: string, days: number) {
  return toDateValue(addUtcDays(new Date(`${value}T00:00:00.000Z`), days));
}

/** Every date of an inclusive range; empty when `end` is before `start`. */
export function eachDateValue(start: string, end: string) {
  const days: string[] = [];
  for (let day = start; day <= end; day = shiftDateValue(day, 1)) {
    days.push(day);
  }
  return days;
}

export function isWeekendDateValue(value: string) {
  const weekday = new Date(`${value}T00:00:00.000Z`).getUTCDay();
  return weekday === 0 || weekday === 6;
}

export type LeaveWorkdayCount = {
  /** Workdays the leave takes, a half day counting as `0.5`. */
  workdays: number;
  /** The same, per calendar year, so each year's allowance is charged with its own dates. */
  workdaysByYear: Record<number, number>;
  /** Holidays that would otherwise have been workdays, which the form reports back. */
  skippedHolidays: number;
  /** Dates of the range no schedule period covers: the member is not employed then. */
  outsideEmploymentDays: number;
};

/**
 * How many workdays a leave takes for a member with the given schedule periods. A date counts when
 * the schedule has a slot on it and it is not a holiday; a half day counts `0.5`.
 */
export function countLeaveWorkdays(
  input: LeaveRange & { holidayDates?: Iterable<string>; schedule: readonly SchedulePeriod[] },
): LeaveWorkdayCount {
  const holidays = new Set(input.holidayDates ?? []);
  const unit = input.dayPart === "FULL" ? 1 : 0.5;
  const workdaysByYear: Record<number, number> = {};
  let workdays = 0;
  let skippedHolidays = 0;
  let outsideEmploymentDays = 0;

  for (const day of eachDateValue(input.startDate, input.endDate)) {
    if (!isEmployedOn(input.schedule, day)) {
      outsideEmploymentDays += 1;
      continue;
    }
    if (!scheduleSlotOn(input.schedule, day)) continue;
    if (holidays.has(day)) {
      skippedHolidays += 1;
      continue;
    }
    workdays += unit;
    const year = Number.parseInt(day.slice(0, 4), 10);
    workdaysByYear[year] = (workdaysByYear[year] ?? 0) + unit;
  }

  return { workdays, workdaysByYear, skippedHolidays, outsideEmploymentDays };
}

/** Whether two leaves claim the same time. A morning and an afternoon of the same day do not. */
export function leaveRangesOverlap(a: LeaveRange, b: LeaveRange) {
  if (a.startDate > b.endDate || b.startDate > a.endDate) return false;

  const halves = new Set([a.dayPart, b.dayPart]);
  return !(halves.size === 2 && !halves.has("FULL"));
}
