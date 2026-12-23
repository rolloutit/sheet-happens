import { findPeriodOn, type DatedPeriod } from "@/src/lib/rate-periods";

export type Pay = { hourlyRate: string; currencyCode: string };
export type PayPeriod = DatedPeriod & Pay;

/** A stretch of days with one hourly pay on one project. `to` is the first day after it. */
export type PayStretch = Pay & {
  from: string;
  to: string | null;
  /** The pay right before it, on the same project. */
  previous: Pay | null;
};

/**
 * What a contractor earns on a project over time: the project's own rate where there is one, the
 * default rate elsewhere. A day on which the amount does not change starts no new stretch, so one
 * order covers it even when two rate rows meet there.
 */
export function listPayStretches(input: {
  assignedFrom: string;
  /** Last day on the project. */
  assignedTo: string | null;
  overridePeriods: readonly PayPeriod[];
  defaultPeriods: readonly PayPeriod[];
}): PayStretch[] {
  const { assignedFrom, assignedTo, overridePeriods, defaultPeriods } = input;
  const starts = [
    ...new Set([
      assignedFrom,
      ...[...overridePeriods, ...defaultPeriods].flatMap((period) =>
        period.validTo ? [period.validFrom, period.validTo] : [period.validFrom],
      ),
    ]),
  ]
    .filter((day) => day >= assignedFrom && (!assignedTo || day <= assignedTo))
    .sort();

  const stretches: PayStretch[] = [];
  let before: Pay | null = null;
  for (const day of starts) {
    const period = findPeriodOn(overridePeriods, day) ?? findPeriodOn(defaultPeriods, day);
    const last = stretches.at(-1);
    if (period && before && samePay(period, before)) continue;
    if (last && !last.to) last.to = day;
    if (period) {
      stretches.push({
        from: day,
        to: null,
        hourlyRate: period.hourlyRate,
        currencyCode: period.currencyCode,
        previous: before,
      });
    }
    before = period ? { hourlyRate: period.hourlyRate, currencyCode: period.currencyCode } : null;
  }
  return stretches;
}

export function samePay(left: Pay, right: Pay) {
  return (
    left.currencyCode === right.currencyCode && Number(left.hourlyRate) === Number(right.hourlyRate)
  );
}
