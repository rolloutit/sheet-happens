/**
 * The arithmetic of a rate history, on plain ISO days so it can be tested without a database.
 *
 * `validTo` is exclusive, as in every rate table: a rate that ends on the 1st of February is last
 * valid on the 31st of January.
 */
export type DatedPeriod = { id: string; validFrom: string; validTo: string | null };

export function findPeriodOn<T extends DatedPeriod>(periods: readonly T[], day: string): T | null {
  return (
    periods.find(
      (period) => period.validFrom <= day && (period.validTo === null || period.validTo > day),
    ) ?? null
  );
}

/** The first period that starts after the day: the next planned change. */
export function findNextPeriod<T extends DatedPeriod>(
  periods: readonly T[],
  day: string,
): T | null {
  return periods.reduce<T | null>(
    (next, period) =>
      period.validFrom > day && (!next || period.validFrom < next.validFrom) ? period : next,
    null,
  );
}

export type PeriodChange =
  /** A period starts on that very day: it is corrected, not split. */
  | { kind: "update"; periodId: string }
  /** A new period up to the next one, closing the period it cuts into, if there is one. */
  | { kind: "insert"; validTo: string | null; closePeriodId: string | null };

/**
 * "From this day the rate is X." It holds until the next change already on record, so a correction
 * in the middle of the history never wipes out what was planned after it.
 */
export function planPeriodChange(periods: readonly DatedPeriod[], validFrom: string): PeriodChange {
  const covering = findPeriodOn(periods, validFrom);

  if (covering?.validFrom === validFrom) return { kind: "update", periodId: covering.id };

  const next = findNextPeriod(periods, validFrom);

  return {
    kind: "insert",
    validTo: covering ? covering.validTo : (next?.validFrom ?? null),
    closePeriodId: covering?.id ?? null,
  };
}

/** The period that takes over the days of a removed one: the one that ended where it began. */
export function findPredecessor<T extends DatedPeriod>(
  periods: readonly T[],
  removed: DatedPeriod,
): T | null {
  return periods.find((period) => period.validTo === removed.validFrom) ?? null;
}
