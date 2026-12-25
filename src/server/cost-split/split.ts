import { scheduleSlotOn, type SchedulePeriod } from "@/src/lib/work-schedules";

import { daysOf, isEmployeeOn, type Employment } from "./employment";
import { roundMoney } from "./rounding";

/** What a project gets of an amount, in cents. */
export type SplitLine = { projectId: string; minutes: number; cents: number };

/**
 * The minutes somebody was contracted for in a month: the working days of their own schedule without
 * the public holidays. Leave stays in. Days before they joined or after they left are in no schedule.
 *
 * Without a schedule for the month at all, which only happens before the first one on record, the month
 * counts as full time.
 */
export function normMinutes({
  schedules,
  month,
  holidays,
  isCounted = () => true,
}: {
  schedules: readonly SchedulePeriod[];
  month: string;
  holidays: ReadonlySet<string>;
  /** Whether they were an employee on that day, for somebody whose schedule nobody ended. */
  isCounted?: (day: string) => boolean;
}) {
  const days = daysOf(month);
  const beforeTheFirst = schedules.every(({ validFrom }) => validFrom > days.at(-1)!);
  const periods: readonly SchedulePeriod[] = beforeTheFirst
    ? [{ ...schedules[0], preset: "FULL_40", validFrom: days[0]!, validTo: null }]
    : schedules;

  return days
    .filter((day) => !holidays.has(day) && isCounted(day))
    .reduce((sum, day) => {
      const slot = scheduleSlotOn(periods, day);
      return sum + (slot ? slot.end - slot.start : 0);
    }, 0);
}

/** The norm of an employee. The running month counts up to `until`, like their pay. */
export function normOf(
  member: Employment,
  month: string,
  { holidays, until }: { holidays: ReadonlySet<string>; until?: string },
) {
  return normMinutes({
    ...{ schedules: member.schedules, month, holidays },
    isCounted: (day) => (until === undefined || day <= until) && isEmployeeOn(member, day),
  });
}

/**
 * Divides a gross salary by hours over the larger of the norm and what was logged. What is left (leave,
 * sick days, time not logged) is the rest, so the lines and the rest always add up to the salary.
 */
export function splitSalary({
  grossCents,
  currencyCode,
  worked,
  normMinutes: norm,
}: {
  grossCents: number;
  currencyCode: string;
  worked: readonly { projectId: string; minutes: number }[];
  normMinutes: number;
}): { lines: SplitLine[]; restCents: number } {
  const parts = byProject(worked.map((part) => ({ ...part, cents: 0 })));
  const divisor = Math.max(
    norm,
    parts.reduce((sum, { minutes }) => sum + minutes, 0),
  );

  let minutesSoFar = 0;
  let centsSoFar = 0;
  const lines = parts.map(({ projectId, minutes }) => {
    minutesSoFar += minutes;
    // Rounded on the running sum: rounding each line could give out more than there is.
    const upToHere =
      minutesSoFar === divisor
        ? grossCents
        : roundMoney((grossCents * minutesSoFar) / divisor, currencyCode);
    const cents = upToHere - centsSoFar;
    centsSoFar = upToHere;
    return { projectId, minutes, cents };
  });
  return { lines, restCents: grossCents - centsSoFar };
}

/** A contractor's timesheet lines by project, which add up to the amount on the invoice. */
export function splitTimesheet({
  currencyCode,
  lines,
}: {
  currencyCode: string;
  lines: readonly SplitLine[];
}): { lines: SplitLine[]; totalCents: number } {
  let exact = 0;
  let centsSoFar = 0;
  const split = byProject(lines).map(({ projectId, minutes, cents }) => {
    exact += cents;
    const share = roundMoney(exact, currencyCode) - centsSoFar;
    centsSoFar += share;
    return { projectId, minutes, cents: share };
  });
  return { lines: split, totalCents: centsSoFar };
}

/** One line for each project, always in the same order, so the same month is always rounded alike. */
function byProject(lines: readonly SplitLine[]) {
  const projects = new Map<string, SplitLine>();
  for (const { projectId, minutes, cents } of lines) {
    const known = projects.get(projectId) ?? { projectId, minutes: 0, cents: 0 };
    known.minutes += minutes;
    known.cents += cents;
    projects.set(projectId, known);
  }
  return [...projects.values()]
    .filter(({ minutes, cents }) => minutes > 0 || cents > 0)
    .sort((left, right) => left.projectId.localeCompare(right.projectId));
}
