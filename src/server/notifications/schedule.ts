import {
  addDays,
  formatDateOnly,
  getMonday,
  parseDateOnly,
} from "@/src/server/time-tracking/dates";

const HOUR_MS = 3_600_000;

export function getWeeklyOccurrence(input: {
  now: Date;
  timezone: string;
  weekday: number;
  time: string;
}) {
  const local = getZonedMinute(input.now, input.timezone);
  const scheduledMinutes = parseClockMinutes(input.time);
  if (local.weekday !== input.weekday || local.minuteOfDay < scheduledMinutes) return null;

  const localDate = parseDateOnly(local.date);
  const weekStart = getMonday(localDate);
  return {
    key: `weekly-hours:${formatDateOnly(localDate)}`,
    weekStart,
    weekEnd: addDays(weekStart, 6),
  };
}

/**
 * The weekly-lock rhythm (`docs/weekly-time-lock.md`, "Reminders"). Every time is Budapest wall
 * time, the same zone the lock closes in, and none is configurable.
 *
 * Before `WEEKLY_LOCK_REMINDERS_START_ON` the old Friday afternoon reminder still runs, on the
 * fixed time its dropped settings columns used to default to. From that date: Friday 09:00 about
 * the current week, Monday 09:00 about the previous week (which closes that night).
 */
export const WEEKLY_LOCK_NOTIFICATION_TIMEZONE = "Europe/Budapest";
export const WEEKLY_LOCK_NOTIFICATION_TIME = "09:00";
export const WEEKLY_LOCK_REMINDERS_START_ON = "2027-01-01";
export const LEGACY_WEEKLY_REMINDER = { weekday: 5, time: "16:00" } as const;

export type WeeklyReminderOccurrence = {
  key: string;
  kind: "legacy" | "friday" | "monday";
  weekStart: Date;
  weekEnd: Date;
};

export function getWeeklyReminderOccurrence(input: {
  now: Date;
  companyTimezone: string;
  /** `false` when the weekly lock is switched off: only the old reminder runs then. */
  lockConfigured: boolean;
}): WeeklyReminderOccurrence | null {
  const budapest = getZonedMinute(input.now, WEEKLY_LOCK_NOTIFICATION_TIMEZONE);
  const newRhythm = input.lockConfigured && budapest.date >= WEEKLY_LOCK_REMINDERS_START_ON;

  if (!newRhythm) {
    const legacy = getWeeklyOccurrence({
      now: input.now,
      timezone: input.companyTimezone,
      ...LEGACY_WEEKLY_REMINDER,
    });
    return legacy ? { ...legacy, kind: "legacy" } : null;
  }

  if (budapest.minuteOfDay < parseClockMinutes(WEEKLY_LOCK_NOTIFICATION_TIME)) return null;
  const localDate = parseDateOnly(budapest.date);
  if (budapest.weekday === 5) {
    const weekStart = getMonday(localDate);
    return {
      key: `weekly-hours:${budapest.date}`,
      kind: "friday",
      weekStart,
      weekEnd: addDays(weekStart, 6),
    };
  }
  if (budapest.weekday === 1) {
    const weekStart = addDays(localDate, -7);
    return {
      key: `weekly-hours:${budapest.date}`,
      kind: "monday",
      weekStart,
      weekEnd: addDays(weekStart, 6),
    };
  }
  return null;
}

/**
 * Tuesday 09:00 Budapest: the week that closed at midnight gets its member summary and its admin
 * digest. Only once the lock is live, so the first one (5 January 2027) covers 28 December – 3
 * January, the week that closed at go-live together with everything before it.
 */
export function getWeekClosedOccurrence(input: { now: Date; lockStartsAt: Date | null }) {
  if (!input.lockStartsAt || input.now < input.lockStartsAt) return null;
  const budapest = getZonedMinute(input.now, WEEKLY_LOCK_NOTIFICATION_TIMEZONE);
  if (budapest.weekday !== 2) return null;
  if (budapest.minuteOfDay < parseClockMinutes(WEEKLY_LOCK_NOTIFICATION_TIME)) return null;

  const weekStart = addDays(parseDateOnly(budapest.date), -8);
  return {
    key: `week-closed:${formatDateOnly(weekStart)}`,
    weekStart,
    weekEnd: addDays(weekStart, 6),
  };
}

/** The wall time the month-end leave reminder goes out, in the company time zone. */
export const LEAVE_REMINDER_TIME = "09:00";

/**
 * The month-end leave reminder: the second-to-last day of the month in the company time zone,
 * from `time` on. Leaves the last day for anyone who still has to record leave or send a sick
 * note. The key is per month, so every dispatcher tick that day lands on the same notification.
 */
export function getMonthEndLeaveReminderOccurrence(input: {
  now: Date;
  timezone: string;
  time: string;
}) {
  const local = getZonedMinute(input.now, input.timezone);
  if (local.minuteOfDay < parseClockMinutes(input.time)) return null;

  const year = Number.parseInt(local.date.slice(0, 4), 10);
  const month = Number.parseInt(local.date.slice(5, 7), 10);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (Number.parseInt(local.date.slice(8, 10), 10) !== lastDay - 1) return null;

  const monthValue = local.date.slice(0, 7);
  return { key: `leave-month-end:${monthValue}`, month: monthValue };
}

/** The wall time the inactive member digest goes out, in the company time zone. */
export const INACTIVE_DIGEST_TIME = "09:00";

/**
 * The first workday of the month in the company time zone, from `time` on. One digest a month,
 * whenever in the month a member's year ran out.
 */
export function getInactiveDigestOccurrence(input: {
  now: Date;
  timezone: string;
  time: string;
  isWorkday: (date: string) => boolean;
}) {
  const local = getZonedMinute(input.now, input.timezone);
  if (local.minuteOfDay < parseClockMinutes(input.time) || !input.isWorkday(local.date)) {
    return null;
  }

  const month = local.date.slice(0, 7);
  for (
    let day = parseDateOnly(`${month}-01`);
    formatDateOnly(day) < local.date;
    day = addDays(day, 1)
  ) {
    if (input.isWorkday(formatDateOnly(day))) return null;
  }
  return { key: `inactive-members:${month}`, today: local.date };
}

export function getInvoiceReminderOccurrence(input: {
  now: Date;
  approvedAt: Date;
  initialDelayHours: number;
  repeatIntervalHours: number;
}) {
  const elapsedHours = Math.floor((input.now.getTime() - input.approvedAt.getTime()) / HOUR_MS);
  if (elapsedHours < input.initialDelayHours) return null;

  return Math.floor((elapsedHours - input.initialDelayHours) / input.repeatIntervalHours);
}

function getZonedMinute(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(value("weekday")) + 1;

  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    weekday,
    minuteOfDay: Number(value("hour")) * 60 + Number(value("minute")),
  };
}

function parseClockMinutes(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}
