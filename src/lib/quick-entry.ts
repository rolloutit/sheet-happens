import { isDateValue, parseDateValue, toDateValue, addUtcDays } from "./date-values";
import { parseDurationToMinutes } from "./duration";
import { matchKeyword, toSearchWords } from "./search-match";
import { foldForSearch } from "./text-search";
import { DAILY_HARD_LIMIT_MINUTES } from "./time-entry-limits";

/**
 * One typed line as a time entry: `2h30 atlas code review` (`docs/universal-search.md` §2).
 *
 * The time comes first, then the project, then what was done. A day may stand on either side of the
 * time, or at the very end. Anywhere else it belongs to the description: "monday standup" is a name.
 */
export type QuickEntryLine = {
  minutes: number;
  /** `null` when no day was typed, which means today. */
  day: QuickEntryDay | null;
  /** The project and the description, as typed. */
  rest: string;
};

export type QuickEntryDay =
  { daysAgo: number } | { weekday: number } | { year?: number; month: number; day: number };

/** Folded, Monday first, with the ending a Hungarian sentence would give them. */
const WEEKDAYS = [
  /^(hetfon?|monday)$/,
  /^(kedd(en)?|tuesday)$/,
  /^(szerdan?|wednesday)$/,
  /^(csutortok(on)?|thursday)$/,
  /^(pentek(en)?|friday)$/,
  /^(szombat(on)?|saturday)$/,
  /^(vasarnap|sunday)$/,
];
const DAYS_AGO: Record<string, number> = {
  ma: 0,
  today: 0,
  tegnap: 1,
  yesterday: 1,
  tegnapelott: 2,
};

/** `2 óra 30 perc` is the longest way to write a time. */
const MAX_DURATION_WORDS = 4;
/** `2h 30` is a time too, but `2h 3 bugs` is not: apart and without a unit only fives count. */
const HOURS_AND_MINUTES =
  /^\d+(?:[.,]\d+)? ?(?:h|hrs?|hours?)(?: ?\d{1,2} ?(?:m|mins?|minutes?)|\d{1,2}| [0-5][05])?$/;
const MINUTES = /^\d+ ?(?:m|mins?|minutes?)$/;
const CLOCK = /^\d{1,2}:\d{2}$/;
/** Halves, quarters and tenths. `12.21` is a day, and a bare `8` could be the start of any search. */
const DECIMAL_HOURS = /^\d{0,2}[.,](?:\d|25|50|75)$/;

/** `null` for any text that does not start with a time, so for nearly every search. */
export function readQuickEntry(text: string): QuickEntryLine | null {
  const words = text.trim().split(/\s+/);
  let day = readDay(words[0]);
  let duration = day && readDuration(words, 1);

  if (!duration) {
    day = null;
    duration = readDuration(words, 0);
  }
  if (!duration) return null;

  let rest = words.slice(duration.end);
  if (!day && (day = readDay(rest[0]))) rest = rest.slice(1);
  if (!day && rest.length > 1 && (day = readClosingDay(rest.at(-1)))) rest = rest.slice(0, -1);

  return { minutes: duration.minutes, day, rest: rest.join(" ") };
}

/** The date meant: a weekday or a date without a year is the last one that was not in the future. */
export function resolveQuickEntryDay(day: QuickEntryDay | null, today: string): string | null {
  const now = parseDateValue(today);
  if (!now) return null;
  if (!day) return today;
  if ("daysAgo" in day) return toDateValue(addUtcDays(now, -day.daysAgo));
  if ("weekday" in day) {
    const weekday = (now.getUTCDay() + 6) % 7;
    return toDateValue(addUtcDays(now, -((weekday - day.weekday + 7) % 7)));
  }

  const inYear = (year: number) =>
    [year, String(day.month).padStart(2, "0"), String(day.day).padStart(2, "0")].join("-");
  const thisYear = now.getUTCFullYear();
  const date = day.year
    ? inYear(day.year)
    : inYear(thisYear) <= today
      ? inYear(thisYear)
      : inYear(thisYear - 1);
  return isDateValue(date) ? date : null;
}

export type QuickEntryMatch<T> = { project: T; description: string };

/**
 * The projects that the first words can mean, each with what is left as the description. Whoever
 * names more of a project comes first; equal matches keep the order they came in.
 */
export function matchQuickEntryProjects<T extends { name: string }>(
  rest: string,
  projects: readonly T[],
): QuickEntryMatch<T>[] {
  const words = rest.split(" ").filter(Boolean);

  return projects
    .map((project) => ({ project, used: countNameWords(words, toSearchWords(project.name)) }))
    .filter(({ used }) => used > 0)
    .sort((a, b) => b.used - a.used)
    .map(({ project, used }) => ({
      project,
      description: toDescription(words.slice(used).join(" ")),
    }));
}

/** Without the dash or colon that somebody put between the project and the text. */
export function toDescription(text: string): string {
  return text.replace(/^[\s:,–—-]+/, "").trim();
}

/**
 * How many of the first typed words name the project. The first may be any word of the name. After it
 * only the very next word of the name counts, and not by a mere two letters or with an ending:
 * "atlas in progress" is not Atlas Integration, nor "nimbus app store" Nimbus Mobile App.
 */
function countNameWords(typed: readonly string[], name: readonly string[]): number {
  let used = 0;
  let next: number | null = null;

  for (const word of typed) {
    const parts = toSearchWords(word);
    let at: number | null = next;
    const named =
      parts.length > 0 &&
      parts.every((part) => {
        const index: number =
          at === null
            ? name.findIndex((known) => startsName(part, known))
            : continuesName(part, name[at])
              ? at
              : -1;
        at = index + 1;
        return index >= 0;
      });
    if (!named) break;
    next = at;
    used += 1;
  }

  return used;
}

/** A single letter starts too many names, unless it is one: "Project X". */
function startsName(part: string, known: string): boolean {
  return known === part || (part.length > 1 && matchKeyword(part, [known]) !== null);
}

function continuesName(part: string, known: string | undefined): boolean {
  return known === part || (part.length > 2 && known !== undefined && known.startsWith(part));
}

function readDuration(words: readonly string[], start: number) {
  for (let length = MAX_DURATION_WORDS; length > 0; length -= 1) {
    const end = start + length;
    if (end > words.length) continue;

    const text = foldForSearch(words.slice(start, end).join(" "))
      .folded.replace(/(\d) ?(?:ora|o)(?![a-z])/g, "$1h")
      .replace(/(\d) ?(?:perc|p)(?![a-z])/g, "$1m");
    const written = HOURS_AND_MINUTES.test(text) || MINUTES.test(text);
    if (!written && !(length === 1 && (CLOCK.test(text) || DECIMAL_HOURS.test(text)))) continue;

    const minutes = parseDurationToMinutes(text);
    if (minutes && minutes <= DAILY_HARD_LIMIT_MINUTES) return { minutes, end };
  }
  return null;
}

function readDay(word: string | undefined): QuickEntryDay | null {
  if (!word) return null;
  const { folded } = foldForSearch(word);

  if (Object.hasOwn(DAYS_AGO, folded)) return { daysAgo: DAYS_AGO[folded]! };
  const weekday = WEEKDAYS.findIndex((name) => name.test(folded));
  if (weekday >= 0) return { weekday };

  const date =
    /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(folded) ??
    /^(?:(\d{4})[./])?(\d{1,2})[./](\d{1,2})\.?$/.exec(folded);
  if (!date) return null;
  const [year, month, day] = [date[1], date[2], date[3]].map((part) => Number(part ?? 0));
  if (!month || !day || month > 12 || day > 31) return null;
  return { ...(year ? { year } : {}), month, day };
}

/** At the end of a description `1.2` is a version, so a date there needs all its digits. */
function readClosingDay(word: string | undefined): QuickEntryDay | null {
  const isShortDate = word && /^\d/.test(word) && !/^(\d{4}[-./])?\d{2}[-./]\d{2}\.?$/.test(word);
  return isShortDate ? null : readDay(word);
}
