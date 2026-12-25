import { findPeriodOn, type DatedPeriod } from "@/src/lib/rate-periods";
import type { SchedulePeriod } from "@/src/lib/work-schedules";
import type { SalaryPeriod } from "@/src/server/salaries";

import { roundMoney } from "./rounding";

type Profile = "EMPLOYEE" | "CONTRACTOR";

/** Hours from an older system can be older than the first profile on record, which then holds for them. */
export function profileOn(
  member: { profiles: (DatedPeriod & { profile: Profile })[]; currentProfile: Profile },
  day: string,
) {
  const [first] = [...member.profiles].sort((left, right) =>
    left.validFrom.localeCompare(right.validFrom),
  );
  if (first && day < first.validFrom) return first.profile;
  return findPeriodOn(member.profiles, day)?.profile ?? member.currentProfile;
}

/** What has to be known of somebody to tell what they are paid for. */
export type Employment = {
  profiles: (DatedPeriod & { profile: Profile })[];
  currentProfile: Profile;
  salary: SalaryPeriod[];
  archivedOn: string | null;
  /** The last day of a schedule is still worked. */
  schedules: readonly SchedulePeriod[];
};

/**
 * Nobody ends the salary of somebody who leaves, but their work schedule or their account does end. A
 * day between two schedules is not paid either. A salary from before the first schedule is.
 */
export function salaryOn(
  { salary, archivedOn, schedules }: Pick<Employment, "salary" | "archivedOn" | "schedules">,
  day: string,
) {
  if (archivedOn !== null && day > archivedOn) return null;
  const employed =
    schedules.every(({ validFrom }) => day < validFrom) ||
    schedules.some(
      ({ validFrom, validTo }) => validFrom <= day && (validTo === null || day <= validTo),
    );
  return employed ? findPeriodOn(salary, day) : null;
}

/** An employee on that day, with an account that was not closed yet. */
export function isEmployeeOn(member: Employment, day: string) {
  return (
    (member.archivedOn === null || day <= member.archivedOn) &&
    profileOn(member, day) === "EMPLOYEE"
  );
}

/**
 * The base salary of a month, by currency, and what the employer pays on top of it. A part month is paid
 * by its calendar days. The running month counts up to `until`.
 */
export function basePayOf(
  member: Employment,
  month: string,
  { until, percentOn = () => 0 }: { until?: string; percentOn?: (day: string) => number } = {},
): { currencyCode: string; grossCents: number; contributionCents: number }[] {
  const days = daysOf(month);
  const exact = new Map<string, { gross: number; contribution: number }>();
  for (const day of days) {
    if ((until !== undefined && day > until) || !isEmployeeOn(member, day)) continue;
    const salary = salaryOn(member, day);
    if (!salary) continue;
    const sum = exact.get(salary.currencyCode) ?? { gross: 0, contribution: 0 };
    exact.set(salary.currencyCode, sum);
    const gross = (Number(salary.amount) * 100) / days.length;
    sum.gross += gross;
    sum.contribution += (gross * percentOn(day)) / 100;
  }
  return [...exact].map(([currencyCode, { gross, contribution }]) => ({
    currencyCode,
    grossCents: roundMoney(gross, currencyCode),
    contributionCents: roundMoney(contribution, currencyCode),
  }));
}

/** Every day of a `YYYY-MM` month. */
export function daysOf(month: string) {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return Array.from(
    { length: new Date(Date.UTC(year, number, 0)).getUTCDate() },
    (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`,
  );
}
