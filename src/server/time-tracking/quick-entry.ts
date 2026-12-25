import type { DurationDisplayFormat } from "@/src/lib/formatting";
import {
  matchQuickEntryProjects,
  readQuickEntry,
  resolveQuickEntryDay,
  toDescription,
} from "@/src/lib/quick-entry";
import { rankMatches } from "@/src/lib/search-match";
import { foldForSearch } from "@/src/lib/text-search";
import { prisma } from "@/src/server/db/client";

import { loadAssignedProjects, loadLockedMonthStarts } from "./assignments";
import { formatDateOnly, getMonthStart, getTodayIsoInTimezone, parseDateOnly } from "./dates";
import {
  buildDescriptionSuggestions,
  loadDescriptionSuggestionRows,
} from "./description-suggestions";
import { findFullDayLeaveDates } from "./leave-guard";
import type { TimeTrackingErrorCode } from "./time-entries";
import { findLockedDates } from "./time-lock";

/** More than this is a list to read, not a line to confirm. */
export const QUICK_ENTRY_LIMIT = 5;
const DESCRIPTION_MAX_LENGTH = 1000;

export type QuickEntry = {
  projectId: string;
  projectName: string;
  description: string;
  durationMinutes: number;
  /** `YYYY-MM-DD` */
  localDate: string;
};

export type QuickEntryResult = {
  /** The member's own today, to call a day by. */
  today: string;
  durationDisplayFormat: DurationDisplayFormat;
  entries: QuickEntry[];
  /** Why there is nothing to save: something is not typed yet, or `createTimeEntry` would refuse. */
  problem: "PROJECT_MISSING" | "DESCRIPTION_MISSING" | TimeTrackingErrorCode | null;
};

export type QuickEntryClient = Pick<
  typeof prisma,
  "member" | "projectAssignment" | "periodLock" | "timeReopening" | "leave" | "timeEntry"
>;

/**
 * What a typed line would log for this member: `2h30 atlas code review`. `null` when it is not such
 * a line, or the member has no project to log on.
 *
 * Only reads. Saving goes through `createTimeEntry`, which checks everything again; the reasons are
 * looked up here so that they show while the line can still be changed. The day's 24-hour limit is
 * left to the save.
 */
export async function findQuickEntries(
  { memberId, text, now }: { memberId: string; text: string; now?: Date },
  { db = prisma }: { db?: QuickEntryClient } = {},
): Promise<QuickEntryResult | null> {
  const line = readQuickEntry(text);
  if (!line) return null;

  const member = await db.member.findUnique({
    where: { id: memberId },
    select: {
      timezone: true,
      durationDisplayFormat: true,
      defaultTrackingMode: true,
      deletedAt: true,
    },
  });
  if (!member || member.deletedAt) return null;

  const today = getTodayIsoInTimezone(member.timezone, now);
  const localDate = resolveQuickEntryDay(line.day, today);
  if (!localDate) return null;
  const date = parseDateOnly(localDate);

  const [projects, suggestionRows, dayProblem] = await Promise.all([
    loadAssignedProjects({
      memberId,
      member,
      from: date,
      to: date,
      db: db as unknown as Parameters<typeof loadAssignedProjects>[0]["db"],
    }),
    loadDescriptionSuggestionRows(
      { memberId, windowEnd: parseDateOnly(today) },
      {
        db: db as unknown as NonNullable<Parameters<typeof loadDescriptionSuggestionRows>[1]>["db"],
      },
    ),
    findDayProblem(db, { memberId, localDate, today, now }),
  ]);
  if (projects.length === 0) return null;

  const answer = (
    problem: QuickEntryResult["problem"],
    entries: QuickEntry[] = [],
  ): QuickEntryResult => ({
    today,
    durationDisplayFormat: member.durationDisplayFormat,
    entries,
    problem,
  });
  if (dayProblem) return answer(dayProblem);

  const suggestions = buildDescriptionSuggestions(suggestionRows, {
    anchor: parseDateOnly(today),
    projectIds: projects.map((project) => project.projectId),
  });
  const tracked = projects.filter((project) => project.trackingMode === "TRACKED");
  // The one used most lately first, so that is what an equally good match offers on top.
  const lastUsed = new Map<string, string>();
  for (const { projectId, lastUsedOn } of suggestions) {
    if (lastUsedOn > (lastUsed.get(projectId) ?? "")) lastUsed.set(projectId, lastUsedOn);
  }
  const byUse = [...tracked].sort((a, b) =>
    (lastUsed.get(b.projectId) ?? "").localeCompare(lastUsed.get(a.projectId) ?? ""),
  );

  let matches = matchQuickEntryProjects(line.rest, byUse);
  if (matches.length === 0) {
    if (matchQuickEntryProjects(line.rest, projects).length > 0) {
      return answer("PROJECT_DECLARES_MONTHLY");
    }
    // With a single project there is nothing to choose, so it need not be named.
    const [only, ...others] = tracked;
    if (!only || others.length > 0) return answer("PROJECT_MISSING");
    matches = [{ project: only, description: toDescription(line.rest) }];
  }

  // Not the weaker matches either: to them the rest of this project's name is what was done.
  if (!matches[0]?.description) return answer("DESCRIPTION_MISSING");
  const described = matches.filter(({ description }) => description);
  if (described.every(({ description }) => description.length > DESCRIPTION_MAX_LENGTH)) {
    return answer("DESCRIPTION_TOO_LONG");
  }

  const entries = described.map(({ project, description }) => {
    const own = suggestions
      .filter((suggestion) => suggestion.projectId === project.projectId)
      .map(({ text: label }) => ({ label }));
    const typed = foldForSearch(description).folded;
    // The member's own capitals and accents for the same text, so a report line does not come in two versions.
    const same = own.find(({ label }) => foldForSearch(label).folded === typed);
    const longer = rankMatches(own, description).filter((candidate) => candidate !== same);

    return [same?.label ?? description, ...longer.map(({ label }) => label)].map((text) => ({
      projectId: project.projectId,
      projectName: project.name,
      description: text,
      durationMinutes: line.minutes,
      localDate,
    }));
  });

  // What was typed, on every project it can mean, before what it could be the start of.
  return answer(
    null,
    [...entries.map(([typed]) => typed!), ...entries.flatMap(([, ...longer]) => longer)].slice(
      0,
      QUICK_ENTRY_LIMIT,
    ),
  );
}

/** The rules of `createTimeEntry` about the day, in its order. */
async function findDayProblem(
  db: QuickEntryClient,
  input: { memberId: string; localDate: string; today: string; now?: Date },
): Promise<TimeTrackingErrorCode | null> {
  const { memberId, localDate, now } = input;
  if (localDate > input.today) return "DATE_IN_FUTURE";

  const monthStart = getMonthStart(parseDateOnly(localDate));
  const [lockedMonths, closedDates, leaveDates] = await Promise.all([
    loadLockedMonthStarts({
      memberId,
      monthStarts: [monthStart],
      db: db as unknown as Parameters<typeof loadLockedMonthStarts>[0]["db"],
    }),
    findLockedDates(db, { memberId, actorMemberId: memberId, dates: [localDate], now }),
    findFullDayLeaveDates(db, memberId, localDate, localDate),
  ]);

  if (lockedMonths.has(formatDateOnly(monthStart))) return "PERIOD_LOCKED";
  if (closedDates.has(localDate)) return "DATE_CLOSED";
  return leaveDates.has(localDate) ? "DAY_ON_LEAVE" : null;
}
