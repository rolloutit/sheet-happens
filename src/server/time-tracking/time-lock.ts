import type { Prisma } from "@/src/server/db/generated/client";
import type { MemberRole } from "@/src/server/db/generated/enums";

import {
  addDays,
  formatDateOnly,
  getMonday,
  getTodayIsoInTimezone,
  localDateTimeToUtc,
  parseDateOnly,
} from "./dates";

/**
 * The weekly time lock (`docs/weekly-time-lock.md`).
 *
 * A week, Monday to Sunday, closes for good at **Tuesday 00:00 in Budapest** after it ends — the
 * Monday-midnight deadline the company works to, CET or CEST as the season has it — and the same
 * instant applies to every member, whatever their own time zone. Entries keep their member-local
 * `localDate`; only the deadline is Budapest's.
 *
 * Nothing is ever written to close a week. Whether a date is closed is computed from the date and
 * the clock on every write, so a missed job or a restart cannot leave a week open. The only rows are
 * the exceptions: a {@link TimeReopeningWindow} lets one member write to some closed dates again for
 * 24 hours.
 *
 * The lock binds members, not admins: a write by an admin passes on any date ({@link
 * isExemptFromTimeLock}), whoever the time belongs to.
 *
 * The monthly `PeriodLock` of a submitted timesheet is a separate lock; a date is writable only if
 * both are open — for an admin too. Declared hours (one monthly figure per project) are outside this
 * lock entirely — their write path never asks it.
 */

/** The deadline's time zone. Fixed, not the company-time-zone setting: the rule is "CET midnight". */
export const TIME_LOCK_TIMEZONE = "Europe/Budapest";

/** How long an admin reopening, or the one a timesheet rejection opens, keeps dates writable. */
export const TIME_REOPENING_DURATION_MS = 24 * 60 * 60 * 1000;

/**
 * Go-live: Tuesday 5 January 2027, 00:00 in Budapest. Before it nothing is closed; at it every date
 * up to Sunday 3 January closes at once, and from then on one week closes each Tuesday.
 */
const DEFAULT_TIME_LOCK_STARTS_AT = "2027-01-04T23:00:00.000Z";

export type TimeReopeningWindow = {
  fromDate: Date;
  toDate: Date;
  openedAt: Date;
  closesAt: Date;
};

/**
 * When the lock starts, or `null` when it is switched off. `TIME_LOCK_STARTS_AT` overrides the
 * go-live constant: an ISO instant moves it, `off` disables the lock. The unit tests and the e2e
 * server run with `off`, because their fixed dates lie in the past and would all be closed.
 */
export function getTimeLockStartsAt(env: Record<string, string | undefined> = process.env) {
  const configured = env.TIME_LOCK_STARTS_AT?.trim();

  if (configured?.toLowerCase() === "off") return null;
  if (configured) {
    const parsed = new Date(configured);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  return new Date(DEFAULT_TIME_LOCK_STARTS_AT);
}

/** The instant the week starting `weekStart` (a Monday) closes: the Tuesday after, 00:00 Budapest. */
export function getWeekCutoff(weekStart: Date) {
  return localDateTimeToUtc({
    localDate: addDays(getMonday(weekStart), 8),
    localTime: "00:00",
    timezone: TIME_LOCK_TIMEZONE,
  });
}

/**
 * The instant `localDate` closes: its week's cutoff, or go-live if that is later. `null` while the
 * lock is switched off.
 */
export function getDateCutoff(localDate: Date, startsAt: Date | null = getTimeLockStartsAt()) {
  if (!startsAt) return null;
  const weekCutoff = getWeekCutoff(localDate);
  return weekCutoff > startsAt ? weekCutoff : startsAt;
}

/**
 * The last closed date (a Sunday, `YYYY-MM-DD`): every date up to and including it is closed. `null`
 * before go-live or when the lock is off.
 *
 * Cutoffs fall on a Budapest midnight, so this is date arithmetic on Budapest's today: from Tuesday
 * on, last week is closed; on a Monday, only the week before it.
 */
export function getClosedThrough(now: Date = new Date(), startsAt = getTimeLockStartsAt()) {
  if (!startsAt || now < startsAt) return null;

  const today = parseDateOnly(getTodayIsoInTimezone(TIME_LOCK_TIMEZONE, now));
  const monday = getMonday(today);
  const isMonday = formatDateOnly(today) === formatDateOnly(monday);

  return formatDateOnly(addDays(monday, isMonday ? -8 : -1));
}

/** True when the week lock alone closes `localDate`, before any reopening is considered. */
export function isDatePastCutoff(
  localDate: Date | string,
  now: Date = new Date(),
  startsAt = getTimeLockStartsAt(),
) {
  const closedThrough = getClosedThrough(now, startsAt);
  const day = typeof localDate === "string" ? localDate : formatDateOnly(localDate);
  return closedThrough !== null && day <= closedThrough;
}

/** True while `window` is live at `now` and covers `day` (`YYYY-MM-DD`). */
export function reopeningCovers(window: TimeReopeningWindow, day: string, now: Date) {
  return (
    window.openedAt <= now &&
    window.closesAt > now &&
    formatDateOnly(window.fromDate) <= day &&
    day <= formatDateOnly(window.toDate)
  );
}

/** The weekly lock holds members to their deadline; admins write to closed weeks freely. */
export function isExemptFromTimeLock(role: MemberRole) {
  return role === "ADMIN";
}

type LockReader = Pick<Prisma.TransactionClient, "timeReopening" | "member">;

/**
 * Of `dates`, the ones the actor cannot write in the member's time: past the cutoff and not covered
 * by a live reopening, and none at all when the actor is an admin. The role is read here rather
 * than taken from the caller, so no write path can forget the rule or claim the exemption. Reads
 * anything only when a date is past the cutoff, so a write in an open week costs no query.
 */
export async function findLockedDates(
  db: LockReader,
  input: {
    memberId: string;
    actorMemberId: string;
    dates: readonly (Date | string)[];
    now?: Date;
    startsAt?: Date | null;
  },
) {
  const now = input.now ?? new Date();
  const startsAt = input.startsAt === undefined ? getTimeLockStartsAt() : input.startsAt;
  const closed = [
    ...new Set(
      input.dates
        .map((date) => (typeof date === "string" ? date : formatDateOnly(date)))
        .filter((day) => isDatePastCutoff(day, now, startsAt)),
    ),
  ].sort();

  if (closed.length === 0) return new Set<string>();

  const actor = await db.member.findUnique({
    where: { id: input.actorMemberId },
    select: { role: true },
  });
  if (actor && isExemptFromTimeLock(actor.role)) return new Set<string>();

  const reopenings = await db.timeReopening.findMany({
    where: {
      memberId: input.memberId,
      openedAt: { lte: now },
      closesAt: { gt: now },
      fromDate: { lte: parseDateOnly(closed[closed.length - 1]!) },
      toDate: { gte: parseDateOnly(closed[0]!) },
    },
    select: { fromDate: true, toDate: true, openedAt: true, closesAt: true },
  });

  return new Set(
    closed.filter((day) => !reopenings.some((window) => reopeningCovers(window, day, now))),
  );
}

/**
 * The dates a reopening of `scope` covers. A week is its seven days; a month is that calendar
 * month's dates only, so the days of a boundary week that fall in the neighbouring month stay
 * closed.
 */
export function getReopeningRange(
  scope: { kind: "week"; weekStart: Date } | { kind: "month"; monthStart: Date },
) {
  if (scope.kind === "week") {
    const fromDate = getMonday(scope.weekStart);
    return { fromDate, toDate: addDays(fromDate, 6) };
  }

  const year = scope.monthStart.getUTCFullYear();
  const month = scope.monthStart.getUTCMonth();
  return {
    fromDate: new Date(Date.UTC(year, month, 1)),
    toDate: new Date(Date.UTC(year, month + 1, 0)),
  };
}
