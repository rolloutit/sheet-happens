import type { AppLocale } from "@/src/i18n/locales";
import type { LeaveDayPartValue } from "@/src/lib/leave-days";
import { formatWeekdayDateLabel, formatWeekdayDateRangeLabel } from "@/src/lib/formatting";

/**
 * What a leave looks like outside Sheet Happens: the Google Calendar out-of-office event and the
 * Slack post. Pure, so every wording and time window is pinned by a unit test.
 *
 * Nothing here ever says what kind of leave it is. Vacation and sick leave look the same in the
 * calendar and in the channel, the same redaction `listLeaveCalendar` applies to colleagues.
 */

export type LeaveSnapshot = {
  startDate: string;
  endDate: string;
  dayPart: LeaveDayPartValue;
};

export type SyncedLeave = LeaveSnapshot & {
  id: string;
  memberName: string;
  /** The member's own time zone: the calendar event's clock and what "today" means for the post. */
  timezone: string;
  workdays: number;
};

/** The working hours each day part blocks; the member adjusts the event in their own calendar. */
const DAY_PART_HOURS = {
  FULL: { start: "08:00", end: "18:00" },
  MORNING: { start: "09:00", end: "13:00" },
  AFTERNOON: { start: "13:00", end: "17:00" },
} as const satisfies Record<LeaveDayPartValue, { start: string; end: string }>;

const POST_ICON = ":spiral_calendar_pad:";

/**
 * Google Calendar event ids are base32hex (`a-v`, `0-9`). A leave's UUID in lowercase hex already
 * is, so the id follows from the leave: a retry after a lost response finds the same event instead
 * of creating a second one.
 */
export function getCalendarEventId(leaveId: string) {
  return `sh${leaveId.replaceAll("-", "").toLowerCase()}`;
}

export type OutOfOfficeEvent = {
  summary: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  declineMessage: string;
};

/**
 * A full day runs 08:00 on the first day to 18:00 on the last, one event across the whole range;
 * a half day blocks 09:00–13:00 or 13:00–17:00. Google forbids all-day out-of-office events, and
 * the wall-clock times are given in the member's own zone so Google applies DST itself.
 */
export function buildOutOfOfficeEvent(leave: SyncedLeave, locale: AppLocale): OutOfOfficeEvent {
  const hours = DAY_PART_HOURS[leave.dayPart];
  return {
    summary: `${leave.memberName} – OoO`,
    start: { dateTime: `${leave.startDate}T${hours.start}:00`, timeZone: leave.timezone },
    end: { dateTime: `${leave.endDate}T${hours.end}:00`, timeZone: leave.timezone },
    declineMessage:
      locale === "hu"
        ? "Szabadságon vagyok, visszaérkezésem után válaszolok."
        : "I'm out of office and will reply when I'm back.",
  };
}

/** The channel post for a live leave; past tense once its last day is behind the member. */
export function buildSlackPost(
  leave: SyncedLeave,
  input: { locale: AppLocale; today: string },
): string {
  const past = leave.endDate < input.today;
  const verb =
    input.locale === "hu"
      ? past
        ? "távol volt"
        : "távol van"
      : past
        ? "was out of office"
        : "is out of office";
  return `${POST_ICON} *${escapeSlack(leave.memberName)}* ${verb}\n${describeWhen(leave, input.locale, leave.workdays)}`;
}

/** What a cancelled leave's post becomes: struck through, so the channel's history stays honest. */
export function buildSlackCancelledPost(
  leave: LeaveSnapshot & { memberName: string },
  locale: AppLocale,
): string {
  const verb = locale === "hu" ? "távol van" : "is out of office";
  const cancelled = locale === "hu" ? "Visszavonva" : "Cancelled";
  return `~${POST_ICON} ${escapeSlack(leave.memberName)} ${verb} · ${describeWhen(leave, locale)}~\n_${cancelled}_`;
}

/** The thread reply under a post whose dates changed, naming what they were. */
export function buildSlackChangeNote(previous: LeaveSnapshot, locale: AppLocale): string {
  const when = describeWhen(previous, locale);
  return locale === "hu"
    ? `_Időpont módosítva (korábban: ${when})_`
    : `_Dates updated (previously ${when})_`;
}

/** The dates, and either the half day's hours or, for a multi-day leave, its workday count. */
function describeWhen(leave: LeaveSnapshot, locale: AppLocale, workdays?: number) {
  const singleDay = leave.startDate === leave.endDate;
  const dates = singleDay
    ? formatWeekdayDateLabel(leave.startDate, locale)
    : formatWeekdayDateRangeLabel(leave.startDate, leave.endDate, locale);

  if (leave.dayPart !== "FULL") {
    const hours = DAY_PART_HOURS[leave.dayPart];
    const part =
      leave.dayPart === "MORNING"
        ? locale === "hu"
          ? "délelőtt"
          : "morning"
        : locale === "hu"
          ? "délután"
          : "afternoon";
    return `${dates} · ${part} (${hours.start}–${hours.end})`;
  }

  if (!singleDay && workdays !== undefined) {
    const unit = locale === "hu" ? "munkanap" : workdays === 1 ? "working day" : "working days";
    return `${dates} · ${workdays} ${unit}`;
  }

  return dates;
}

/** Slack reads `&`, `<` and `>` as markup; a name is text. */
function escapeSlack(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
