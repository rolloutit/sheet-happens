import { isWeekendDateValue, shiftDateValue } from "@/src/lib/leave-days";
import { prisma } from "@/src/server/db/client";
import { listTransferredDays } from "@/src/server/leave/transferred-workdays";
import {
  formatDateOnly,
  getTodayIsoInTimezone,
  parseDateOnly,
} from "@/src/server/time-tracking/dates";
import type { NotificationRuleValue } from "./configuration";
import { enqueueNotification } from "./delivery";

/**
 * Asking for the sick note (orvosi igazolás) until it is uploaded.
 *
 * In Hungary the doctor issues the note when the illness is over, so the leave usually exists
 * before its note does. The employee hears from us when the leave starts, on its last day, on
 * their first workday back, and then every workday morning until the note is in or the deadline
 * has passed: the 6th of the month after the one the leave ended in, the latest the accountant
 * takes it for that month's payroll. The last workday up to the deadline says so. Every reminder
 * also asks the employee to tell us at once if the doctor's note will not be in by then. After the
 * deadline the admin dashboard lists the leave as missing its note, and the reminders stop.
 *
 * Every time is wall time in the company time zone, from `SICK_NOTE_REMINDER_TIME` on. The keys
 * are per leave and stage (and per day once the leave is over), so the dispatcher, which runs
 * every few seconds, enqueues each reminder once.
 */

export const SICK_NOTE_REMINDER_TIME = "09:00";

/** The day of the following month by which the accountant needs a month's sick notes. */
export const SICK_NOTE_DEADLINE_DAY = 6;

export type SickNoteReminderStage = "started" | "lastDay" | "returned" | "daily" | "final";

export type SickNoteReminderOccurrence = {
  stage: SickNoteReminderStage;
  /** Unique per leave: the idempotency key of the notification, without the recipient. */
  key: string;
  /**
   * The last day the note is asked for: the 6th of the month after the one the leave ended in, or
   * the employee's first workday back, should that ever be later.
   */
  deadline: string;
};

/** The last day of the month a date falls in. */
export function monthEndOf(date: string) {
  const year = Number.parseInt(date.slice(0, 4), 10);
  const month = Number.parseInt(date.slice(5, 7), 10);
  return formatDateOnly(new Date(Date.UTC(year, month, 0)));
}

/** The sick note deadline of a leave ending on `endDate`: the 6th of the following month. */
export function sickNoteDeadlineOf(endDate: string) {
  const year = Number.parseInt(endDate.slice(0, 4), 10);
  const month = Number.parseInt(endDate.slice(5, 7), 10);
  return formatDateOnly(new Date(Date.UTC(year, month, SICK_NOTE_DEADLINE_DAY)));
}

/** The first workday after `date`; a month of days off at most, so a broken calendar cannot hang. */
export function firstWorkdayAfter(date: string, isWorkday: (date: string) => boolean) {
  let day = shiftDateValue(date, 1);
  for (let step = 0; step < 31 && !isWorkday(day); step += 1) day = shiftDateValue(day, 1);
  return day;
}

/**
 * Which reminder, if any, a sick leave without its note gets today. `isWorkday` decides the
 * mornings after the leave (weekends and public holidays are skipped); the leave's own first and
 * last day are announced whatever weekday they fall on.
 */
export function getSickNoteReminderOccurrence(input: {
  leaveId: string;
  startDate: string;
  endDate: string;
  today: string;
  isWorkday: (date: string) => boolean;
}): SickNoteReminderOccurrence | null {
  const { leaveId, startDate, endDate, today } = input;
  const backOn = firstWorkdayAfter(endDate, input.isWorkday);
  const noteDue = sickNoteDeadlineOf(endDate);
  const deadline = backOn > noteDue ? backOn : noteDue;
  if (today < startDate || today > deadline) return null;

  if (today === endDate)
    return { stage: "lastDay", key: `sick-note:${leaveId}:last-day`, deadline };
  if (today < endDate) return { stage: "started", key: `sick-note:${leaveId}:started`, deadline };
  if (!input.isWorkday(today)) return null;

  const key = `sick-note:${leaveId}:${today}`;
  const firstWorkdayBack = today === backOn;
  let lastWorkdayBeforeDeadline = true;
  for (let day = shiftDateValue(today, 1); day <= deadline; day = shiftDateValue(day, 1)) {
    if (input.isWorkday(day)) {
      lastWorkdayBeforeDeadline = false;
      break;
    }
  }

  // The last chance wins over "welcome back": a leave that ends just before the deadline still has
  // to be told that today is the day.
  if (lastWorkdayBeforeDeadline) return { stage: "final", key, deadline };
  if (firstWorkdayBack) return { stage: "returned", key, deadline };
  return { stage: "daily", key, deadline };
}

/** Minutes past midnight of `now` in `timezone`, for the "from 09:00 on" gate. */
function minuteOfDay(now: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return value("hour") * 60 + value("minute");
}

function clockMinutes(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

/**
 * Enqueues today's reminders for every live sick leave of an active employee that still has no
 * sick note. Only leaves that end last month or later can be due (last month's until the 6th),
 * so that is all it reads.
 */
export async function projectSickNoteReminders(input: {
  now: Date;
  companyTimezone: string;
  rule: NotificationRuleValue | undefined;
}) {
  const { rule } = input;
  if (!rule || (!rule.emailEnabled && !rule.inAppEnabled)) return 0;
  if (minuteOfDay(input.now, input.companyTimezone) < clockMinutes(SICK_NOTE_REMINDER_TIME)) {
    return 0;
  }

  const today = getTodayIsoInTimezone(input.companyTimezone, input.now);
  const monthStart = `${today.slice(0, 7)}-01`;
  const previousMonthStart = `${shiftDateValue(monthStart, -1).slice(0, 7)}-01`;
  const leaves = await prisma.leave.findMany({
    where: {
      type: "SICK",
      deletedAt: null,
      startDate: { lte: parseDateOnly(today) },
      endDate: { gte: parseDateOnly(previousMonthStart) },
      OR: [{ attachmentDocumentId: null }, { attachmentDocument: { deletedAt: { not: null } } }],
      member: { currentProfile: "EMPLOYEE", status: "ACTIVE", deletedAt: null },
    },
    select: {
      id: true,
      startDate: true,
      endDate: true,
      member: { select: { id: true, email: true, locale: true } },
    },
  });
  if (leaves.length === 0) return 0;

  // Last month to next: the first workday back, and the workdays up to the deadline, of a leave
  // ending today lie in next month.
  const [holidays, transferredDays] = await Promise.all([
    prisma.publicHoliday.findMany({
      where: {
        date: {
          gte: parseDateOnly(previousMonthStart),
          lte: parseDateOnly(monthEndOf(shiftDateValue(monthEndOf(today), 1))),
        },
      },
      select: { date: true },
    }),
    listTransferredDays(),
  ]);
  const daysOff = new Set([
    ...holidays.map(({ date }) => formatDateOnly(date)),
    ...transferredDays.map(({ restDate }) => restDate),
  ]);
  const workedWeekends = new Set(transferredDays.map(({ workedDate }) => workedDate));
  const isWorkday = (date: string) =>
    workedWeekends.has(date) || (!isWeekendDateValue(date) && !daysOff.has(date));

  let count = 0;
  for (const leave of leaves) {
    const startDate = formatDateOnly(leave.startDate);
    const endDate = formatDateOnly(leave.endDate);
    const occurrence = getSickNoteReminderOccurrence({
      leaveId: leave.id,
      startDate,
      endDate,
      today,
      isWorkday,
    });
    if (!occurrence) continue;

    await enqueueNotification({
      recipient: {
        memberId: leave.member.id,
        email: leave.member.email,
        locale: leave.member.locale,
      },
      type: "SICK_NOTE_REMINDER",
      idempotencyKey: `${occurrence.key}:${leave.member.id}`,
      actionUrl: "/leave?view=list",
      metadata: {
        leaveId: leave.id,
        stage: occurrence.stage,
        startDate,
        endDate,
        deadline: occurrence.deadline,
      },
      emailEnabled: rule.emailEnabled,
      inAppEnabled: rule.inAppEnabled,
      createdAt: input.now,
    });
    count += 1;
  }
  return count;
}
