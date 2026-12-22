import { isoWeekNumber } from "@/src/lib/date-values";
import { DAILY_SOFT_WARNING_MINUTES } from "@/src/lib/time-entry-limits";
import { prisma } from "@/src/server/db/client";

import {
  addDays,
  buildWeekDays,
  formatDateOnly,
  getMonday,
  getTodayIsoInTimezone,
  getWeekEnd,
  parseDateOnly,
} from "./dates";
import type { TimeGridDay } from "./dates";
import { loadDailyTargets } from "./daily-targets";
import { loadHolidaysByDate, type DayHoliday } from "./day-holidays";
import {
  loadRangeEntries,
  loadTrackingMember,
  loadTrackingRangeContext,
  type RunningTimerView,
  type TimeEntryDraftView,
  type TimeGridAssignedProject,
  type TimeGridEntry,
} from "./time-entries";
import type { DescriptionSuggestion } from "./description-suggestions";
import type { TimeReopeningView } from "./reopenings";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** How many ISO weeks one page of the day log covers. */
export const TIME_DAYS_PAGE_WEEKS = 2;

export type TimeDaysDay = TimeGridDay & {
  /** A Hungarian public holiday falls on the day. Display only: the day still takes entries. */
  holiday: DayHoliday | null;
  /** What the member is expected to log; `0` on a day off. */
  targetMinutes: number;
  totalMinutes: number;
  /** Newest first: timed entries by start time, then duration-only ones. */
  entries: TimeGridEntry[];
};

export type TimeDaysWeek = {
  weekStart: string;
  weekEnd: string;
  isoWeek: number;
  totalMinutes: number;
  /** Newest first. A future day is listed only when it already holds entries. */
  days: TimeDaysDay[];
};

export type MemberTimeDays = {
  memberId: string;
  timezone: string;
  todayIso: string;
  thisWeek: string;
  /** The day the window ends on (clamped to today), which the `day` URL param names. */
  anchorDay: string;
  rangeStart: string;
  rangeEnd: string;
  /** The anchor one page back, and one page forward — `null` when the window already holds today. */
  previousAnchor: string;
  nextAnchor: string | null;
  totalMinutes: number;
  /**
   * The window's weeks, newest first. On the page that holds today they are preceded by any later
   * week that still holds entries — see {@link getMemberTimeDays}.
   */
  weeks: TimeDaysWeek[];
  /** Whether anything was logged before `rangeStart`, which is what keeps the scroll going. */
  hasEarlier: boolean;
  lockedMonthStarts: string[];
  closedThrough: string | null;
  reopenings: TimeReopeningView[];
  projects: TimeGridAssignedProject[];
  recentProjects: TimeGridAssignedProject[];
  runningTimer: RunningTimerView | null;
  entryDraft: TimeEntryDraftView | null;
  descriptionSuggestions: DescriptionSuggestion[];
};

/**
 * The day log behind `/time?view=days`: `weeks` ISO weeks ending with the week that holds
 * `endDay` (default today), newest first, each with its days newest first.
 *
 * A future date no longer takes an entry (`DATE_IN_FUTURE`), but entries logged ahead before that
 * rule still exist and still count toward their month. So the page that holds today also carries
 * every later day with entries on it — in this week or a later one — which is the only place they
 * can be corrected, moved back or deleted. `rangeStart`/`rangeEnd` keep describing the window
 * itself.
 */
export async function getMemberTimeDays(input: {
  memberId: string;
  endDay?: Date | null;
  weeks?: number;
  now?: Date;
}): Promise<MemberTimeDays> {
  const member = await loadTrackingMember(input.memberId);
  const todayIso = getTodayIsoInTimezone(member.timezone, input.now);
  const today = parseDateOnly(todayIso);
  const weekCount = Math.max(1, Math.floor(input.weeks ?? TIME_DAYS_PAGE_WEEKS));
  // A future anchor has nothing to show; it reads as today.
  const anchor = input.endDay && input.endDay < today ? input.endDay : today;
  const lastWeekStart = getMonday(anchor);
  const firstWeekStart = addDays(lastWeekStart, -7 * (weekCount - 1));
  const rangeEnd = getWeekEnd(lastWeekStart);

  const thisWeek = getMonday(today);
  const holdsToday = lastWeekStart >= thisWeek;

  const [earlier, latestAhead] = await Promise.all([
    prisma.timeEntry.findFirst({
      where: {
        memberId: member.id,
        deletedAt: null,
        source: { not: "DECLARED" },
        localDate: { lt: firstWeekStart },
      },
      select: { id: true },
    }),
    holdsToday
      ? prisma.timeEntry.findFirst({
          where: {
            memberId: member.id,
            deletedAt: null,
            source: { not: "DECLARED" },
            localDate: { gt: rangeEnd },
          },
          orderBy: { localDate: "desc" },
          select: { localDate: true },
        })
      : null,
  ]);
  const aheadWeekCount = latestAhead
    ? Math.round((getMonday(latestAhead.localDate).getTime() - lastWeekStart.getTime()) / WEEK_MS)
    : 0;
  const loadEnd = addDays(rangeEnd, 7 * aheadWeekCount);

  const [context, entries, holidays] = await Promise.all([
    loadTrackingRangeContext({ member, from: firstWeekStart, to: loadEnd }),
    loadRangeEntries({ memberId: member.id, from: firstWeekStart, to: loadEnd }),
    loadHolidaysByDate(formatDateOnly(firstWeekStart), formatDateOnly(loadEnd)),
  ]);

  const targets = await loadDailyTargets({
    memberId: member.id,
    from: formatDateOnly(firstWeekStart),
    to: formatDateOnly(loadEnd),
    daysOff: new Set([...holidays.keys(), ...context.leaveDates]),
  });

  const weekStarts = Array.from({ length: weekCount + aheadWeekCount }, (_, index) =>
    addDays(lastWeekStart, 7 * (aheadWeekCount - index)),
  );
  const weeks = buildTimeDaysWeeks({
    weekStarts,
    todayIso,
    lockedMonthStarts: context.lockedMonthStarts,
    leaveDates: context.leaveDates,
    closedDates: context.closedDates,
    holidays,
    targets,
    entries,
  });
  const nextAnchor = holdsToday ? null : addDays(anchor, 7 * weekCount);

  return {
    memberId: member.id,
    timezone: member.timezone,
    todayIso,
    thisWeek: formatDateOnly(thisWeek),
    anchorDay: formatDateOnly(anchor),
    rangeStart: formatDateOnly(firstWeekStart),
    rangeEnd: formatDateOnly(rangeEnd),
    previousAnchor: formatDateOnly(addDays(anchor, -7 * weekCount)),
    nextAnchor: nextAnchor ? formatDateOnly(nextAnchor < today ? nextAnchor : today) : null,
    totalMinutes: weeks.reduce((sum, week) => sum + week.totalMinutes, 0),
    weeks,
    hasEarlier: earlier !== null,
    lockedMonthStarts: [...context.lockedMonthStarts],
    closedThrough: context.closedThrough,
    reopenings: context.reopenings,
    projects: context.projects,
    recentProjects: context.recentProjects,
    runningTimer: context.runningTimer,
    entryDraft: context.entryDraft,
    descriptionSuggestions: context.descriptionSuggestions,
  };
}

/**
 * The pure half: weeks and days newest first, entries grouped per day. A future day is kept only
 * when it holds entries, and a week left with no day at all is dropped.
 */
export function buildTimeDaysWeeks(input: {
  weekStarts: readonly Date[];
  todayIso: string;
  lockedMonthStarts: Set<string>;
  leaveDates: Set<string>;
  closedDates?: Set<string>;
  holidays?: ReadonlyMap<string, DayHoliday>;
  /** Minutes by date; a date left out has the usual 8 hours. */
  targets?: ReadonlyMap<string, number>;
  entries: readonly TimeGridEntry[];
}): TimeDaysWeek[] {
  const entriesByDay = new Map<string, TimeGridEntry[]>();

  for (const entry of input.entries) {
    entriesByDay.set(entry.localDate, [...(entriesByDay.get(entry.localDate) ?? []), entry]);
  }

  return [...input.weekStarts]
    .sort((a, b) => b.getTime() - a.getTime())
    .map((weekStart) => {
      const days = buildWeekDays({
        weekStart,
        todayIso: input.todayIso,
        lockedMonthStarts: input.lockedMonthStarts,
        leaveDates: input.leaveDates,
        closedDates: input.closedDates,
      })
        .filter((day) => day.state !== "future" || entriesByDay.has(day.isoDate))
        .reverse()
        .map((day): TimeDaysDay => {
          const dayEntries = sortNewestFirst(entriesByDay.get(day.isoDate) ?? []);

          return {
            ...day,
            holiday: input.holidays?.get(day.isoDate) ?? null,
            targetMinutes: input.targets?.get(day.isoDate) ?? DAILY_SOFT_WARNING_MINUTES,
            totalMinutes: dayEntries.reduce((sum, entry) => sum + entry.durationMinutes, 0),
            entries: dayEntries,
          };
        });
      const weekStartIso = formatDateOnly(weekStart);

      return {
        weekStart: weekStartIso,
        weekEnd: formatDateOnly(getWeekEnd(weekStart)),
        isoWeek: isoWeekNumber(weekStartIso),
        totalMinutes: days.reduce((sum, day) => sum + day.totalMinutes, 0),
        days,
      };
    })
    .filter((week) => week.days.length > 0);
}

/** Input order is creation order; reversing it first keeps duration-only entries newest first. */
function sortNewestFirst(entries: readonly TimeGridEntry[]) {
  return [...entries].reverse().sort((a, b) => {
    if (a.startTime && b.startTime) return b.startTime.localeCompare(a.startTime);
    if (a.startTime) return -1;
    if (b.startTime) return 1;
    return 0;
  });
}
