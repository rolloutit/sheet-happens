import { describe, expect, it } from "vitest";

import { dailyTargetMinutes } from "./daily-target";
import type { WorkSchedulePresetValue } from "./work-schedules";

const MONDAY = "2027-01-04";
const FRIDAY = "2027-01-08";
const SATURDAY = "2027-01-09";

const target = (date: string, overrides: Partial<Parameters<typeof dailyTargetMinutes>[0]> = {}) =>
  dailyTargetMinutes({
    date,
    schedule: [],
    weeklyTargetMinutes: null,
    dayOff: false,
    halfLeave: false,
    ...overrides,
  });
const schedule = (preset: WorkSchedulePresetValue) => [
  { preset, validFrom: "2020-01-01", validTo: null },
];

describe("dailyTargetMinutes", () => {
  it("follows the work schedule", () => {
    expect(target(MONDAY, { schedule: schedule("PART_20") })).toBe(240);
    expect(target(FRIDAY, { schedule: schedule("PART_32") })).toBe(0);
    expect(target(SATURDAY, { schedule: schedule("FULL_40") })).toBe(0);
  });

  it("is 8 hours on weekdays without a schedule", () => {
    expect(target(MONDAY)).toBe(480);
    expect(target(SATURDAY)).toBe(0);
  });

  it("gives the Saturday of a transferred pair a weekday's target without a schedule", () => {
    const transferredDays = [{ workedDate: SATURDAY, restDate: MONDAY }];
    expect(target(SATURDAY, { transferredDays })).toBe(480);
    expect(target(SATURDAY, { transferredDays, weeklyTargetMinutes: 25 * 60 })).toBe(300);
    expect(target("2027-01-16", { transferredDays })).toBe(0);
  });

  it("spreads a weekly target over the days worked", () => {
    expect(target(MONDAY, { weeklyTargetMinutes: 25 * 60 })).toBe(300);
    // 16 hours on a four-day week: 4 hours a day, still none on Friday.
    const part32 = { schedule: schedule("PART_32"), weeklyTargetMinutes: 16 * 60 };
    expect(target(MONDAY, part32)).toBe(240);
    expect(target(FRIDAY, part32)).toBe(0);
    expect(target(MONDAY, { weeklyTargetMinutes: 0 })).toBe(0);
  });

  it("drops on a day off and halves on a half-day leave", () => {
    expect(target(MONDAY, { dayOff: true })).toBe(0);
    expect(target(MONDAY, { halfLeave: true })).toBe(240);
  });
});
