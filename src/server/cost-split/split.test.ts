import { describe, expect, it } from "vitest";

import type { SchedulePeriod, WorkSchedulePresetValue } from "@/src/lib/work-schedules";

import { normMinutes, splitSalary, splitTimesheet } from ".";

const HOUR = 60;
const schedule = (
  preset: WorkSchedulePresetValue,
  validFrom = "2025-01-01",
  validTo: string | null = null,
): SchedulePeriod => ({ preset, validFrom, validTo });
/** November 2026 starts on a Sunday: 21 working days. */
const norm = (schedules: SchedulePeriod[], holidays: string[] = [], lastDay?: string) =>
  normMinutes({
    ...{ schedules, month: "2026-11", holidays: new Set(holidays) },
    isCounted: (day) => lastDay === undefined || day <= lastDay,
  }) / HOUR;

describe("normMinutes", () => {
  it("counts the working days of the person's own schedule", () => {
    expect(norm([schedule("FULL_40")])).toBe(168);
    expect(norm([schedule("PART_20")])).toBe(84);
    expect(norm([schedule("PART_30")])).toBe(13 * 8 + 4 * 6);
  });

  it("leaves out public holidays, but not a holiday on a day off", () => {
    expect(norm([schedule("FULL_40")], ["2026-11-01"])).toBe(168);
    expect(norm([schedule("FULL_40")], ["2026-11-02"])).toBe(160);
  });

  it("leaves out the days before somebody joined and after they left", () => {
    expect(norm([schedule("FULL_40", "2026-11-16")])).toBe(88);
    expect(norm([schedule("FULL_40", "2025-01-01", "2026-11-06")])).toBe(40);
    expect(norm([schedule("FULL_40")], [], "2026-11-06")).toBe(40);
  });

  it("follows a schedule that changes within the month", () => {
    const periods = [
      schedule("FULL_40", "2025-01-01", "2026-11-15"),
      schedule("PART_20", "2026-11-16"),
    ];
    expect(norm(periods)).toBe(10 * 8 + 11 * 4);
  });

  it("moves a transferred workday", () => {
    const transferredDays = [{ workedDate: "2026-11-07", restDate: "2026-12-24" }];
    expect(norm([{ ...schedule("FULL_40"), transferredDays }])).toBe(176);
  });

  it("counts a month before the first schedule as full time, and one after the last as nothing", () => {
    expect(norm([])).toBe(168);
    expect(norm([schedule("PART_20", "2026-12-01")])).toBe(168);
    expect(norm([schedule("PART_20", "2025-01-01", "2026-10-31")])).toBe(0);
  });
});

const salary = (
  gross: number,
  worked: Record<string, number>,
  normHours: number,
  currencyCode = "HUF",
) => {
  const { lines, restCents } = splitSalary({
    ...{ grossCents: gross * 100, currencyCode, normMinutes: normHours * HOUR },
    worked: Object.entries(worked).map(([projectId, hours]) => ({
      ...{ projectId, minutes: hours * HOUR },
    })),
  });
  return {
    lines: Object.fromEntries(lines.map(({ projectId, cents }) => [projectId, cents / 100])),
    rest: restCents / 100,
  };
};

describe("splitSalary", () => {
  it("divides over the norm, and leaves the rest", () => {
    expect(salary(800_000, { atlas: 80, vega: 40 }, 160)).toEqual({
      lines: { atlas: 400_000, vega: 200_000 },
      rest: 200_000,
    });
  });

  it("divides over the logged hours when there are more of them", () => {
    expect(salary(400_000, { atlas: 60, vega: 40 }, 80)).toEqual({
      lines: { atlas: 240_000, vega: 160_000 },
      rest: 0,
    });
  });

  it("leaves everything as the rest when nothing was logged", () => {
    expect(salary(500_000, {}, 168)).toEqual({ lines: {}, rest: 500_000 });
    expect(salary(500_000, {}, 0)).toEqual({ lines: {}, rest: 500_000 });
  });

  it("keeps the hours of somebody without a norm", () => {
    expect(salary(500_000, { atlas: 3 }, 0)).toEqual({ lines: { atlas: 500_000 }, rest: 0 });
  });

  it("adds up to the salary however it is rounded", () => {
    for (let gross = 300_000; gross < 300_400; gross += 7) {
      for (const normHours of [0, 21, 168]) {
        for (const currency of ["HUF", "EUR"]) {
          const { lines, rest } = salary(gross, { a: 7, b: 7, c: 7 }, normHours, currency);
          const parts = [...Object.values(lines), rest];
          expect(Math.round(parts.reduce((sum, part) => sum + part * 100, 0))).toBe(gross * 100);
          expect(Math.min(...parts)).toBeGreaterThanOrEqual(0);
          if (currency === "HUF") expect(parts.every(Number.isInteger)).toBe(true);
        }
      }
    }
  });

  it("adds up the hours of the same project", () => {
    const { lines } = splitSalary({
      ...{ grossCents: 100_000, currencyCode: "HUF", normMinutes: 100 },
      worked: [
        { projectId: "a", minutes: 20 },
        { projectId: "a", minutes: 30 },
      ],
    });
    expect(lines).toEqual([{ projectId: "a", minutes: 50, cents: 50_000 }]);
  });
});

describe("splitTimesheet", () => {
  it("adds the lines up by project, in whole forints that make up the invoice", () => {
    const lines = [
      { projectId: "a", minutes: 60, cents: 1_000_040 },
      { projectId: "b", minutes: 60, cents: 1_000_040 },
      { projectId: "a", minutes: 60, cents: 1_000_040 },
      { projectId: "c", minutes: 60, cents: 1_000_040 },
    ];
    const split = splitTimesheet({ currencyCode: "HUF", lines });
    expect(split.totalCents).toBe(4_000_200);
    expect(split.lines.map(({ cents }) => cents)).toEqual([2_000_100, 1_000_000, 1_000_100]);
    expect(split.lines[0]).toMatchObject({ projectId: "a", minutes: 120 });
  });

  it("keeps the cents of another currency", () => {
    const lines = [{ projectId: "a", minutes: 60, cents: 5_833 }];
    expect(splitTimesheet({ currencyCode: "EUR", lines })).toEqual({ lines, totalCents: 5_833 });
  });
});
