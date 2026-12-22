import { describe, expect, it } from "vitest";

import {
  formatSlotTime,
  isWorkSchedulePreset,
  periodsOverlap,
  presetSlot,
  presetWeeklyMinutes,
  remainingHalfSlot,
  scheduleSlotOn,
  weekdayIndex,
} from "./work-schedules";

describe("work schedule presets", () => {
  it("adds up to the contracted weekly hours", () => {
    expect(presetWeeklyMinutes("FULL_40")).toBe(40 * 60);
    expect(presetWeeklyMinutes("PART_32")).toBe(32 * 60);
    expect(presetWeeklyMinutes("PART_30")).toBe(30 * 60);
    expect(presetWeeklyMinutes("PART_20")).toBe(20 * 60);
  });

  it("has Friday off for 32 and 30 hours and a short Thursday for 30", () => {
    expect(presetSlot("PART_32", 4)).toBeNull();
    expect(presetSlot("PART_30", 4)).toBeNull();
    expect(presetSlot("PART_30", 3)).toEqual({ start: 540, end: 900 });
    expect(presetSlot("PART_20", 0)).toEqual({ start: 540, end: 780 });
  });

  it("never schedules a weekend", () => {
    for (const preset of ["FULL_40", "PART_32", "PART_30", "PART_20"] as const) {
      expect(presetSlot(preset, 5)).toBeNull();
      expect(presetSlot(preset, 6)).toBeNull();
    }
  });

  it("recognises preset values", () => {
    expect(isWorkSchedulePreset("PART_30")).toBe(true);
    expect(isWorkSchedulePreset("PART_31")).toBe(false);
  });
});

describe("scheduleSlotOn", () => {
  const periods = [
    { preset: "PART_20" as const, validFrom: "2027-01-01", validTo: "2027-02-28" },
    { preset: "FULL_40" as const, validFrom: "2027-03-01", validTo: null },
  ];

  it("uses the period covering the date, inclusive on both ends", () => {
    expect(weekdayIndex("2027-02-26")).toBe(4);
    expect(scheduleSlotOn(periods, "2027-02-26")).toEqual({ start: 540, end: 780 });
    expect(scheduleSlotOn(periods, "2027-03-01")).toEqual({ start: 540, end: 1020 });
  });

  it("is null before employment starts", () => {
    expect(scheduleSlotOn(periods, "2026-12-31")).toBeNull();
  });
});

describe("remainingHalfSlot", () => {
  it("keeps the other half of the day", () => {
    expect(remainingHalfSlot({ start: 540, end: 1020 }, "MORNING")).toEqual({
      start: 780,
      end: 1020,
    });
    expect(remainingHalfSlot({ start: 540, end: 900 }, "AFTERNOON")).toEqual({
      start: 540,
      end: 720,
    });
    expect(formatSlotTime(660)).toBe("11:00");
  });
});

describe("periodsOverlap", () => {
  it("treats touching inclusive periods as overlapping and open ends as unbounded", () => {
    expect(
      periodsOverlap(
        { validFrom: "2027-01-01", validTo: "2027-01-31" },
        { validFrom: "2027-01-31", validTo: null },
      ),
    ).toBe(true);
    expect(
      periodsOverlap(
        { validFrom: "2027-01-01", validTo: "2027-01-30" },
        { validFrom: "2027-01-31", validTo: null },
      ),
    ).toBe(false);
  });
});

describe("transferred workdays", () => {
  // Friday 2 January 2026 off, Saturday 10 January worked instead.
  const transferredDays = [{ workedDate: "2026-01-10", restDate: "2026-01-02" }];
  const period = (preset: "FULL_40" | "PART_32") => [
    { preset, validFrom: "2020-01-01", validTo: null, transferredDays },
  ];

  it("frees the weekday and gives its hours to the Saturday", () => {
    expect(scheduleSlotOn(period("FULL_40"), "2026-01-02")).toBeNull();
    expect(scheduleSlotOn(period("FULL_40"), "2026-01-10")).toEqual({ start: 540, end: 1020 });
    expect(scheduleSlotOn(period("FULL_40"), "2026-01-17")).toBeNull();
  });

  it("leaves someone who is off on that weekday free on the Saturday too", () => {
    expect(scheduleSlotOn(period("PART_32"), "2026-01-10")).toBeNull();
  });
});
