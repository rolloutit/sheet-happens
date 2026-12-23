import { describe, expect, it } from "vitest";

import {
  countLeaveWorkdays,
  eachDateValue,
  isWeekendDateValue,
  leaveRangesOverlap,
} from "./leave-days";

describe("eachDateValue", () => {
  it("lists every day of an inclusive range, across a month boundary", () => {
    expect(eachDateValue("2026-10-30", "2026-11-02")).toEqual([
      "2026-10-30",
      "2026-10-31",
      "2026-11-01",
      "2026-11-02",
    ]);
  });

  it("is empty for a reversed range", () => {
    expect(eachDateValue("2026-10-02", "2026-10-01")).toEqual([]);
  });
});

describe("isWeekendDateValue", () => {
  it("treats Saturday and Sunday as the weekend", () => {
    expect(isWeekendDateValue("2026-10-09")).toBe(false); // Friday
    expect(isWeekendDateValue("2026-10-10")).toBe(true);
    expect(isWeekendDateValue("2026-10-11")).toBe(true);
    expect(isWeekendDateValue("2026-10-12")).toBe(false);
  });
});

describe("countLeaveWorkdays", () => {
  const fullTime = [{ preset: "FULL_40" as const, validFrom: "2020-01-01", validTo: null }];
  const count = (input: Parameters<typeof countLeaveWorkdays>[0]) => {
    const { workdays, skippedHolidays } = countLeaveWorkdays(input);
    return { workdays, skippedHolidays };
  };

  it("counts Monday to Friday and skips the weekend", () => {
    expect(
      count({
        startDate: "2026-10-05",
        endDate: "2026-10-18",
        dayPart: "FULL",
        schedule: fullTime,
      }),
    ).toEqual({ workdays: 10, skippedHolidays: 0 });
  });

  it("skips a public holiday that falls on a workday and reports it", () => {
    expect(
      count({
        startDate: "2026-10-19",
        endDate: "2026-10-25",
        dayPart: "FULL",
        holidayDates: ["2026-10-23"],
        schedule: fullTime,
      }),
    ).toEqual({ workdays: 4, skippedHolidays: 1 });
  });

  it("does not report a holiday that falls on a weekend as skipped", () => {
    expect(
      count({
        startDate: "2026-10-26",
        endDate: "2026-11-01",
        dayPart: "FULL",
        holidayDates: new Set(["2026-11-01"]),
        schedule: fullTime,
      }),
    ).toEqual({ workdays: 5, skippedHolidays: 0 });
  });

  it("counts a half day as 0.5", () => {
    expect(
      count({
        startDate: "2026-10-07",
        endDate: "2026-10-07",
        dayPart: "MORNING",
        schedule: fullTime,
      }),
    ).toEqual({ workdays: 0.5, skippedHolidays: 0 });
  });

  it("is zero for a range that only covers a weekend", () => {
    expect(
      count({
        startDate: "2026-10-10",
        endDate: "2026-10-11",
        dayPart: "FULL",
        schedule: fullTime,
      }),
    ).toEqual({ workdays: 0, skippedHolidays: 0 });
  });

  it("skips the weekday a part-time schedule has off", () => {
    const thirty = [{ preset: "PART_30" as const, validFrom: "2020-01-01", validTo: null }];
    // Monday 2027-01-04 to Sunday 2027-01-10: Friday is off for 30 h.
    expect(
      count({ startDate: "2027-01-04", endDate: "2027-01-10", dayPart: "FULL", schedule: thirty }),
    ).toEqual({ workdays: 4, skippedHolidays: 0 });
    expect(
      count({ startDate: "2027-01-08", endDate: "2027-01-08", dayPart: "FULL", schedule: thirty }),
    ).toEqual({ workdays: 0, skippedHolidays: 0 });
  });

  it("follows a schedule change inside the range", () => {
    const changed = [
      { preset: "PART_32" as const, validFrom: "2020-01-01", validTo: "2027-01-07" },
      { preset: "FULL_40" as const, validFrom: "2027-01-08", validTo: null },
    ];
    // Thu 7th (32 h, worked), Fri 8th (now full time, worked).
    expect(
      count({ startDate: "2027-01-07", endDate: "2027-01-08", dayPart: "FULL", schedule: changed })
        .workdays,
    ).toBe(2);
  });

  it("splits the count by calendar year", () => {
    expect(
      countLeaveWorkdays({
        startDate: "2026-12-28",
        endDate: "2027-01-05",
        dayPart: "FULL",
        holidayDates: ["2027-01-01"],
        schedule: fullTime,
      }).workdaysByYear,
    ).toEqual({ 2026: 4, 2027: 2 });
  });

  it("reports the dates no schedule period covers", () => {
    const fromMonday = [{ preset: "FULL_40" as const, validFrom: "2027-01-04", validTo: null }];
    expect(
      countLeaveWorkdays({
        startDate: "2026-12-31",
        endDate: "2027-01-05",
        dayPart: "FULL",
        schedule: fromMonday,
      }),
    ).toMatchObject({ workdays: 2, outsideEmploymentDays: 4 });
  });
});

describe("leaveRangesOverlap", () => {
  const full = (startDate: string, endDate: string) => ({
    startDate,
    endDate,
    dayPart: "FULL" as const,
  });

  it("detects intersecting and touching ranges", () => {
    expect(
      leaveRangesOverlap(full("2026-10-05", "2026-10-09"), full("2026-10-09", "2026-10-12")),
    ).toBe(true);
    expect(
      leaveRangesOverlap(full("2026-10-05", "2026-10-09"), full("2026-10-10", "2026-10-12")),
    ).toBe(false);
  });

  it("lets a morning and an afternoon share a day", () => {
    const morning = { startDate: "2026-10-07", endDate: "2026-10-07", dayPart: "MORNING" as const };
    const afternoon = { ...morning, dayPart: "AFTERNOON" as const };

    expect(leaveRangesOverlap(morning, afternoon)).toBe(false);
    expect(leaveRangesOverlap(morning, morning)).toBe(true);
    expect(leaveRangesOverlap(morning, full("2026-10-07", "2026-10-07"))).toBe(true);
  });
});

describe("countLeaveWorkdays over a transferred workday", () => {
  it("charges the worked Saturday and not the day off it replaces", () => {
    const schedule = [
      {
        preset: "FULL_40" as const,
        validFrom: "2020-01-01",
        validTo: null,
        transferredDays: [{ workedDate: "2026-01-10", restDate: "2026-01-02" }],
      },
    ];
    const count = (startDate: string, endDate: string) =>
      countLeaveWorkdays({ startDate, endDate, dayPart: "FULL", schedule }).workdays;

    expect(count("2026-01-02", "2026-01-02")).toBe(0);
    expect(count("2026-01-05", "2026-01-11")).toBe(6);
  });
});
