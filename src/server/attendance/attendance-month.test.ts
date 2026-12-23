import { describe, expect, it } from "vitest";

import type { SchedulePeriod } from "@/src/lib/work-schedules";
import {
  buildAttendanceMonth,
  diffAttendanceMonths,
  hashAttendanceMonth,
  type AttendanceLeaveInput,
  type BuildAttendanceMonthInput,
} from "./attendance-month";

// January 2027: the 1st is a Friday and a public holiday; the 4th is a Monday.
const full = (validFrom = "2020-01-01", validTo: string | null = null): SchedulePeriod[] => [
  { preset: "FULL_40", validFrom, validTo },
];

function build(overrides: Partial<BuildAttendanceMonthInput> = {}) {
  return buildAttendanceMonth({
    year: 2027,
    month: 1,
    members: [{ id: "m1", firstName: "Kitti", lastName: "Szabó" }],
    schedules: new Map([["m1", full()]]),
    holidays: new Set(["2027-01-01"]),
    leaves: [],
    ...overrides,
  });
}

function cellOn(month: ReturnType<typeof build>, date: string, memberId = "m1") {
  const index = month.days.findIndex((day) => day.date === date);
  return month.members.find((member) => member.memberId === memberId)!.cells[index];
}

const leave = (overrides: Partial<AttendanceLeaveInput>): AttendanceLeaveInput => ({
  memberId: "m1",
  type: "VACATION",
  startDate: "2027-01-05",
  endDate: "2027-01-05",
  dayPart: "FULL",
  ...overrides,
});

describe("buildAttendanceMonth", () => {
  it("lists every day of the month with its weekday, weekend and holiday", () => {
    const month = build();

    expect(month.days).toHaveLength(31);
    expect(month.days[0]).toEqual({
      date: "2027-01-01",
      weekday: 4,
      weekend: false,
      holiday: true,
    });
    expect(month.days[1]).toMatchObject({ date: "2027-01-02", weekend: true });
    expect(month.days[3]).toMatchObject({ date: "2027-01-04", weekday: 0, weekend: false });
  });

  it("applies the rules in order: not employed, weekend, holiday, off day, then the schedule", () => {
    const month = build({
      members: [
        { id: "m1", firstName: "Kitti", lastName: "Szabó" },
        { id: "m2", firstName: "Tamás", lastName: "Kónya" },
      ],
      schedules: new Map([
        ["m1", full("2027-01-05")],
        ["m2", [{ preset: "PART_30", validFrom: "2020-01-01", validTo: null }]],
      ]),
    });

    expect(cellOn(month, "2027-01-04")).toEqual({ kind: "none" });
    expect(cellOn(month, "2027-01-05")).toEqual({
      kind: "work",
      start: 540,
      end: 1020,
      minutes: 480,
    });
    expect(cellOn(month, "2027-01-09")).toEqual({ kind: "weekend" });
    expect(cellOn(month, "2027-01-01", "m2")).toEqual({ kind: "holiday" });
    // Thursday 9–15 and the Friday off for a 30-hour week.
    expect(cellOn(month, "2027-01-07", "m2")).toEqual({
      kind: "work",
      start: 540,
      end: 900,
      minutes: 360,
    });
    expect(cellOn(month, "2027-01-08", "m2")).toEqual({ kind: "off" });
  });

  it("marks full-day vacation and sick leave, but never over a weekend, holiday or off day", () => {
    const month = build({
      leaves: [
        leave({ startDate: "2026-12-31", endDate: "2027-01-05" }),
        leave({ type: "SICK", startDate: "2027-01-06", endDate: "2027-01-06" }),
      ],
    });

    expect(cellOn(month, "2027-01-01")).toEqual({ kind: "holiday" });
    expect(cellOn(month, "2027-01-02")).toEqual({ kind: "weekend" });
    expect(cellOn(month, "2027-01-04")).toEqual({ kind: "leave", leave: "vacation" });
    expect(cellOn(month, "2027-01-06")).toEqual({ kind: "leave", leave: "sick" });
  });

  it("keeps the worked half of a half-day leave, on a part-time slot too", () => {
    const month = build({
      members: [
        { id: "m1", firstName: "Kitti", lastName: "Szabó" },
        { id: "m2", firstName: "Kolos", lastName: "Karácsony" },
      ],
      schedules: new Map([
        ["m1", full()],
        ["m2", [{ preset: "PART_20", validFrom: "2020-01-01", validTo: null }]],
      ]),
      leaves: [
        leave({ dayPart: "MORNING" }),
        leave({ memberId: "m2", type: "SICK", dayPart: "AFTERNOON" }),
      ],
    });

    expect(cellOn(month, "2027-01-05")).toEqual({
      kind: "halfLeave",
      leave: "vacation",
      part: "MORNING",
      start: 780,
      end: 1020,
      minutes: 240,
    });
    expect(cellOn(month, "2027-01-05", "m2")).toEqual({
      kind: "halfLeave",
      leave: "sick",
      part: "AFTERNOON",
      start: 540,
      end: 660,
      minutes: 120,
    });
  });

  it("shows a morning and an afternoon leave on one day as two halves", () => {
    const month = build({
      leaves: [leave({ dayPart: "MORNING" }), leave({ type: "SICK", dayPart: "AFTERNOON" })],
    });

    expect(cellOn(month, "2027-01-05")).toEqual({
      kind: "twoHalves",
      morning: "vacation",
      afternoon: "sick",
    });
  });

  it("totals worked minutes and leave days per member", () => {
    const month = build({
      leaves: [
        leave({ startDate: "2027-01-04", endDate: "2027-01-05" }),
        leave({ type: "SICK", startDate: "2027-01-06", endDate: "2027-01-06", dayPart: "MORNING" }),
      ],
    });

    // January 2027 has 20 workdays after New Year: 17 full days plus one half worked.
    expect(month.members[0]!.totals).toEqual({
      minutes: 17 * 480 + 240,
      vacationHalfDays: 4,
      sickHalfDays: 1,
    });
  });

  it("includes only members employed in the month, sorted by Hungarian name order", () => {
    const month = build({
      members: [
        { id: "a", firstName: "Ákos", lastName: "Kapéter" },
        { id: "b", firstName: "Tamás", lastName: "Kónya" },
        { id: "c", firstName: "Kolos", lastName: "Karácsony" },
        { id: "d", firstName: "Gone", lastName: "Already" },
        { id: "e", firstName: "Nobody", lastName: "Contractor" },
      ],
      schedules: new Map([
        ["a", full()],
        ["b", full()],
        ["c", full()],
        ["d", full("2020-01-01", "2026-12-31")],
      ]),
    });

    expect(month.members.map((member) => member.memberId)).toEqual(["a", "c", "b"]);
  });
});

describe("buildAttendanceMonth with corrections", () => {
  const corrected = (date: string, start = 8 * 60, end = 16 * 60) => ({
    memberId: "m1",
    date,
    start,
    end,
  });

  it("replaces the schedule's hours, on a weekend, a holiday and before employment not at all", () => {
    const month = build({
      schedules: new Map([["m1", full("2027-01-02")]]),
      overrides: [
        corrected("2027-01-01"), // before the first period: still not employed
        corrected("2027-01-04"),
        corrected("2027-01-09", 10 * 60, 14 * 60), // a Saturday
      ],
    });

    expect(cellOn(month, "2027-01-01")).toEqual({ kind: "none" });
    expect(cellOn(month, "2027-01-04")).toEqual({
      kind: "work",
      start: 480,
      end: 960,
      minutes: 480,
      edited: true,
    });
    expect(cellOn(month, "2027-01-09")).toMatchObject({ kind: "work", minutes: 240, edited: true });
    expect(cellOn(month, "2027-01-05")).toEqual({
      kind: "work",
      start: 540,
      end: 1020,
      minutes: 480,
    });
  });

  it("is the worked half on a half-leave day, and gives way to a full day or two halves", () => {
    const month = build({
      leaves: [
        leave({ startDate: "2027-01-05", endDate: "2027-01-05", dayPart: "MORNING" }),
        leave({ startDate: "2027-01-06", endDate: "2027-01-06", dayPart: "FULL", type: "SICK" }),
        leave({ startDate: "2027-01-07", endDate: "2027-01-07", dayPart: "MORNING" }),
        leave({ startDate: "2027-01-07", endDate: "2027-01-07", dayPart: "AFTERNOON" }),
      ],
      overrides: [
        corrected("2027-01-05", 13 * 60, 18 * 60),
        corrected("2027-01-06"),
        corrected("2027-01-07"),
      ],
    });

    expect(cellOn(month, "2027-01-05")).toEqual({
      kind: "halfLeave",
      leave: "vacation",
      part: "MORNING",
      start: 780,
      end: 1080,
      minutes: 300,
      edited: true,
    });
    expect(cellOn(month, "2027-01-06")).toEqual({ kind: "leave", leave: "sick" });
    expect(cellOn(month, "2027-01-07")).toMatchObject({ kind: "twoHalves" });
  });

  it("drops a correction that a half leave recorded later runs into", () => {
    // Corrected to 8–16, then a morning off: 8–16 runs into 9–13, so the schedule's 13–17 stands.
    const month = build({
      leaves: [leave({ startDate: "2027-01-05", endDate: "2027-01-05", dayPart: "MORNING" })],
      overrides: [corrected("2027-01-05")],
    });

    expect(cellOn(month, "2027-01-05")).toEqual({
      kind: "halfLeave",
      leave: "vacation",
      part: "MORNING",
      start: 780,
      end: 1020,
      minutes: 240,
    });
    expect(month.members[0]!.totals).toMatchObject({
      minutes: expect.any(Number),
      vacationHalfDays: 1,
    });
  });

  it("keeps work on a weekend or a holiday inside a vacation", () => {
    const month = build({
      holidays: new Set(["2027-01-06"]),
      leaves: [leave({ startDate: "2027-01-04", endDate: "2027-01-11", dayPart: "FULL" })],
      overrides: [corrected("2027-01-06", 600, 840), corrected("2027-01-09", 600, 840)],
    });

    expect(cellOn(month, "2027-01-06")).toMatchObject({ kind: "work", minutes: 240, edited: true });
    expect(cellOn(month, "2027-01-09")).toMatchObject({ kind: "work", minutes: 240, edited: true });
    expect(cellOn(month, "2027-01-07")).toEqual({ kind: "leave", leave: "vacation" });
  });

  it("counts corrected minutes in the total and leaves an uncorrected month's hash alone", () => {
    const plain = build();
    expect(hashAttendanceMonth(build({ overrides: [] }))).toBe(hashAttendanceMonth(plain));

    const month = build({ overrides: [corrected("2027-01-04", 8 * 60, 18 * 60)] });
    expect(month.members[0]!.totals.minutes).toBe(plain.members[0]!.totals.minutes + 120);
    expect(hashAttendanceMonth(month)).not.toBe(hashAttendanceMonth(plain));
  });
});

describe("diffAttendanceMonths", () => {
  it("reports changed cells, added and removed members, and ignores renames", () => {
    const before = build({
      members: [
        { id: "m1", firstName: "Kitti", lastName: "Szabó" },
        { id: "m2", firstName: "Ákos", lastName: "Kapéter" },
      ],
      schedules: new Map([
        ["m1", full()],
        ["m2", full()],
      ]),
    });
    const after = build({
      members: [
        { id: "m1", firstName: "Kitti", lastName: "Szabó-Nagy" },
        { id: "m3", firstName: "Új", lastName: "Kolléga" },
      ],
      schedules: new Map([
        ["m1", full()],
        ["m3", full()],
      ]),
      leaves: [leave({})],
    });

    expect(diffAttendanceMonths(before, after)).toEqual([
      { type: "memberAdded", memberId: "m3", name: "Kolléga Új" },
      {
        type: "cell",
        memberId: "m1",
        name: "Szabó-Nagy Kitti",
        date: "2027-01-05",
        before: { kind: "work", start: 540, end: 1020, minutes: 480 },
        after: { kind: "leave", leave: "vacation" },
      },
      { type: "memberRemoved", memberId: "m2", name: "Kapéter Ákos" },
    ]);
  });

  it("compares cells by value, whatever order a jsonb round trip left their keys in", () => {
    const month = build({ leaves: [leave({ dayPart: "MORNING" })] });
    // Postgres returns jsonb objects with their keys reordered.
    const stored = JSON.parse(
      JSON.stringify(month, (_key, value: unknown) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).reverse())
          : value,
      ),
    ) as typeof month;

    expect(diffAttendanceMonths(stored, month)).toEqual([]);
    expect(hashAttendanceMonth(stored)).toBe(hashAttendanceMonth(month));
  });

  it("hashes the record, not the names", () => {
    const month = build();
    const renamed = build({ members: [{ id: "m1", firstName: "Kitti", lastName: "Other" }] });
    const changed = build({ leaves: [leave({})] });

    expect(hashAttendanceMonth(renamed)).toBe(hashAttendanceMonth(month));
    expect(hashAttendanceMonth(changed)).not.toBe(hashAttendanceMonth(month));
    expect(diffAttendanceMonths(month, month)).toEqual([]);
  });
});

describe("a transferred workday in the record", () => {
  // Friday 8 January off, Saturday 16 January worked instead.
  const schedules = new Map([
    [
      "m1",
      [
        {
          preset: "FULL_40" as const,
          validFrom: "2020-01-01",
          validTo: null,
          transferredDays: [{ workedDate: "2027-01-16", restDate: "2027-01-08" }],
        },
      ],
    ],
  ]);

  it("records the Saturday as worked and the weekday as a day off, not a holiday", () => {
    const month = build({ schedules });

    expect(cellOn(month, "2027-01-08")).toEqual({ kind: "off" });
    expect(cellOn(month, "2027-01-16")).toEqual({
      kind: "work",
      start: 540,
      end: 1020,
      minutes: 480,
    });
    expect(cellOn(month, "2027-01-17")).toEqual({ kind: "weekend" });
    expect(month.members[0]!.totals.minutes).toBe(build().members[0]!.totals.minutes);
  });

  it("lets a leave take the Saturday", () => {
    const month = build({
      schedules,
      leaves: [leave({ startDate: "2027-01-16", endDate: "2027-01-16" })],
    });
    expect(cellOn(month, "2027-01-16")).toEqual({ kind: "leave", leave: "vacation" });
  });
});
