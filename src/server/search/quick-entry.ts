import {
  formatDayCardLabel,
  formatHoursWithUnit,
  formatWeekdayDateLabel,
} from "@/src/lib/formatting";
import { findQuickEntries, type QuickEntryResult } from "@/src/server/time-tracking/quick-entry";

import type { QuickEntryRow, SearchContext } from "./types";

const problemKeys: Partial<Record<NonNullable<QuickEntryResult["problem"]>, string>> = {
  PROJECT_MISSING: "AppShell.command.quickEntry.projectMissing",
  DESCRIPTION_MISSING: "AppShell.command.quickEntry.descriptionMissing",
  DESCRIPTION_TOO_LONG: "TimeTrackingActions.fields.descriptionMax",
  PROJECT_DECLARES_MONTHLY: "TimeTrackingActions.errors.projectDeclaresMonthly",
  DATE_IN_FUTURE: "TimeTrackingActions.errors.dateInFuture",
  PERIOD_LOCKED: "TimeTrackingActions.errors.periodLocked",
  DATE_CLOSED: "TimeTrackingActions.errors.dateClosed",
  DAY_ON_LEAVE: "TimeTrackingActions.errors.dayOnLeave",
};

/**
 * The palette's rows for a line like `2h30 atlas code review`: what Enter would save, on the
 * viewer's own time only, or what stands in the way.
 */
export async function findQuickEntryRows(
  { viewer, locale, t, query }: SearchContext & { query: string },
  deps?: Parameters<typeof findQuickEntries>[1],
): Promise<QuickEntryRow[]> {
  const found = await findQuickEntries({ memberId: viewer.memberId, text: query }, deps);
  if (!found) return [];

  if (found.problem) {
    const key = problemKeys[found.problem] ?? "TimeTrackingActions.errors.generic";
    return [{ title: t(key), entry: null }];
  }

  return found.entries.map(({ projectName, ...entry }) => ({
    title: entry.description,
    subtitle: [
      formatHoursWithUnit(entry.durationMinutes, locale, found.durationDisplayFormat),
      projectName,
      dayLabel(entry.localDate),
    ].join(" · "),
    entry,
  }));

  function dayLabel(localDate: string) {
    if (localDate === found!.today) return t("AppShell.command.quickEntry.today");
    return localDate.slice(0, 4) === found!.today.slice(0, 4)
      ? formatDayCardLabel(localDate, locale)
      : formatWeekdayDateLabel(localDate, locale);
  }
}
