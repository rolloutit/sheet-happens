import { describe, expect, it } from "vitest";

import { findNextPeriod, findPeriodOn, findPredecessor, planPeriodChange } from "./rate-periods";

const history = [
  { id: "a", validFrom: "2026-01-01", validTo: "2026-07-01" },
  { id: "b", validFrom: "2026-07-01", validTo: null },
];

describe("rate periods", () => {
  it("ends a rate the day before its exclusive end", () => {
    expect(findPeriodOn(history, "2026-06-30")?.id).toBe("a");
    expect(findPeriodOn(history, "2026-07-01")?.id).toBe("b");
    expect(findPeriodOn(history, "2025-12-31")).toBeNull();
  });

  it("finds the nearest later period whatever the order", () => {
    const periods = [
      { id: "far", validFrom: "2027-06-01", validTo: null },
      { id: "near", validFrom: "2027-02-01", validTo: "2027-06-01" },
    ];
    expect(findNextPeriod(periods, "2027-01-15")?.id).toBe("near");
    expect(findNextPeriod(periods, "2027-02-01")?.id).toBe("far");
    expect(findNextPeriod(periods, "2027-06-01")).toBeNull();
  });

  it("closes the running rate and leaves the new one open", () => {
    expect(planPeriodChange(history, "2027-02-01")).toEqual({
      kind: "insert",
      validTo: null,
      closePeriodId: "b",
    });
  });

  it("keeps a later planned change when an earlier date is entered", () => {
    expect(planPeriodChange(history, "2026-03-01")).toEqual({
      kind: "insert",
      validTo: "2026-07-01",
      closePeriodId: "a",
    });
    expect(planPeriodChange(history, "2025-06-01")).toEqual({
      kind: "insert",
      validTo: "2026-01-01",
      closePeriodId: null,
    });
  });

  it("corrects a period that starts on the same day", () => {
    expect(planPeriodChange(history, "2026-07-01")).toEqual({ kind: "update", periodId: "b" });
  });

  it("starts an open rate when there is no history", () => {
    expect(planPeriodChange([], "2027-01-01")).toEqual({
      kind: "insert",
      validTo: null,
      closePeriodId: null,
    });
  });

  it("finds who takes over the days of a removed period", () => {
    expect(findPredecessor(history, history[1])?.id).toBe("a");
    expect(findPredecessor(history, history[0])).toBeNull();
  });
});
