import { describe, expect, it } from "vitest";

import { listPayStretches, type PayPeriod } from "./pay";

const period = (
  validFrom: string,
  validTo: string | null,
  hourlyRate: string,
  currencyCode = "EUR",
): PayPeriod => ({ id: validFrom, validFrom, validTo, hourlyRate, currencyCode });

const stretches = (
  overridePeriods: PayPeriod[],
  defaultPeriods: PayPeriod[],
  assigned: [string, string | null] = ["2026-01-01", null],
) =>
  listPayStretches({
    assignedFrom: assigned[0],
    assignedTo: assigned[1],
    overridePeriods,
    defaultPeriods,
  }).map(
    ({ from, to, hourlyRate, previous }) =>
      `${from}..${to ?? ""} ${hourlyRate} (${previous?.hourlyRate ?? "-"})`,
  );

describe("listPayStretches", () => {
  it("starts with the assignment, not with an older rate", () => {
    expect(stretches([], [period("2020-01-01", null, "30")])).toEqual(["2026-01-01.. 30 (-)"]);
  });

  it("names the pay a change replaces", () => {
    expect(
      stretches([], [period("2025-01-01", "2026-06-01", "30"), period("2026-06-01", null, "35")]),
    ).toEqual(["2026-01-01..2026-06-01 30 (-)", "2026-06-01.. 35 (30)"]);
  });

  it("takes the project's own rate over the default, and returns to it", () => {
    expect(
      stretches(
        [period("2026-03-01", "2026-05-01", "40")],
        [period("2025-01-01", "2026-04-01", "30"), period("2026-04-01", null, "32")],
      ),
    ).toEqual([
      "2026-01-01..2026-03-01 30 (-)",
      "2026-03-01..2026-05-01 40 (30)",
      "2026-05-01.. 32 (40)",
    ]);
  });

  it("does not ask for an order where only the rate row changes and the pay does not", () => {
    expect(
      stretches([period("2026-03-01", null, "30.00")], [period("2025-01-01", null, "30")]),
    ).toEqual(["2026-01-01.. 30 (-)"]);
  });

  it("leaves a hole without pay, and calls nothing before it the earlier pay", () => {
    expect(
      stretches([], [period("2026-01-01", "2026-02-01", "30"), period("2026-04-01", null, "30")]),
    ).toEqual(["2026-01-01..2026-02-01 30 (-)", "2026-04-01.. 30 (-)"]);
  });

  it("ignores changes after the last day on the project", () => {
    expect(
      stretches(
        [],
        [period("2025-01-01", "2026-06-01", "30"), period("2026-06-01", null, "35")],
        ["2026-01-01", "2026-05-31"],
      ),
    ).toEqual(["2026-01-01.. 30 (-)"]);
  });
});
