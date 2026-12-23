import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TimeGridEntry } from "./time-entries";

const timeEntryFindMany = vi.fn();
const timeEntryFindFirst = vi.fn();
const timeEntryGroupBy = vi.fn();
const holidaysInRange = vi.fn();

vi.mock("@/src/server/db/client", () => ({
  prisma: {
    member: {
      findUnique: vi.fn(async () => ({
        id: "member-1",
        timezone: "Europe/Budapest",
        deletedAt: null,
        defaultTrackingMode: "TRACKED",
        currentProfile: "EMPLOYEE",
        weeklyTargetMinutes: null,
      })),
    },
    periodLock: { findMany: vi.fn(async () => []) },
    projectAssignment: { findMany: vi.fn(async () => []) },
    timeEntry: {
      findMany: (args: unknown) => timeEntryFindMany(args),
      findFirst: (args: unknown) => timeEntryFindFirst(args),
      groupBy: (args: unknown) => timeEntryGroupBy(args),
    },
    runningTimer: { findUnique: vi.fn(async () => null) },
    timeEntryDraft: { findUnique: vi.fn(async () => null) },
    leave: { findMany: vi.fn(async () => []) },
  },
}));

vi.mock("@/src/server/attendance/schedules", () => ({
  listSchedulePeriods: async () =>
    new Map([["member-1", [{ preset: "PART_20", validFrom: "2020-01-01", validTo: null }]]]),
}));

vi.mock("@/src/server/leave/transferred-workdays", () => ({ listTransferredDays: async () => [] }));

vi.mock("./day-holidays", () => ({
  loadHolidaysByDate: (from: string, to: string) => holidaysInRange(from, to),
}));

const { buildTimeDaysWeeks, getMemberTimeDays } = await import("./time-days");

const ALL_SAINTS = { localName: "Mindenszentek", name: "All Saints Day" };

function dateOnly(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

function entry(overrides: Partial<TimeGridEntry> & { id: string; localDate: string }) {
  return {
    projectId: "project-1",
    projectAssignmentId: "assignment-1",
    durationMinutes: 60,
    description: overrides.id,
    billable: true,
    source: "FORM",
    startedAt: null,
    endedAt: null,
    startTime: null,
    endTime: null,
    locked: false,
    updatedAt: "2026-11-10T09:00:00.000Z",
    adminModification: null,
    ...overrides,
  } satisfies TimeGridEntry;
}

/** Tuesday 10 November 2026, in week 46. */
const NOW = new Date("2026-11-10T09:00:00.000Z");

describe("buildTimeDaysWeeks", () => {
  const weeks = buildTimeDaysWeeks({
    weekStarts: [dateOnly("2026-11-02"), dateOnly("2026-11-09")],
    todayIso: "2026-11-10",
    lockedMonthStarts: new Set(),
    leaveDates: new Set(["2026-11-06"]),
    entries: [
      entry({ id: "mon-a", localDate: "2026-11-09", startTime: "09:00", durationMinutes: 90 }),
      entry({ id: "mon-b", localDate: "2026-11-09", durationMinutes: 30 }),
      entry({ id: "mon-c", localDate: "2026-11-09", startTime: "13:00", durationMinutes: 120 }),
      entry({ id: "wed", localDate: "2026-11-04", durationMinutes: 240 }),
      // Logged ahead before future dates were refused: its day stays in the log so it can be fixed.
      entry({ id: "future", localDate: "2026-11-12", durationMinutes: 60 }),
    ],
  });

  it("orders weeks and days newest first and drops future days that hold nothing", () => {
    expect(weeks.map((week) => week.weekStart)).toEqual(["2026-11-09", "2026-11-02"]);
    expect(weeks[0]?.days.map((day) => day.isoDate)).toEqual([
      "2026-11-12",
      "2026-11-10",
      "2026-11-09",
    ]);
    expect(weeks[1]?.days).toHaveLength(7);
    expect(weeks[1]?.days[0]?.isoDate).toBe("2026-11-08");
  });

  it("numbers the weeks and totals days and weeks", () => {
    expect(weeks.map((week) => week.isoWeek)).toEqual([46, 45]);
    expect(weeks[0]?.totalMinutes).toBe(300);
    expect(weeks[1]?.totalMinutes).toBe(240);
    expect(weeks[0]?.days[2]?.totalMinutes).toBe(240);
  });

  it("keeps an entry on a future day of the current week, flagged and counted", () => {
    const thursday = weeks[0]?.days[0];

    expect(thursday).toMatchObject({ isoDate: "2026-11-12", state: "future", totalMinutes: 60 });
    expect(thursday?.entries.map((item) => item.id)).toEqual(["future"]);
  });

  it("drops a week that lies wholly ahead and holds nothing", () => {
    const built = buildTimeDaysWeeks({
      weekStarts: [dateOnly("2026-11-09"), dateOnly("2026-11-16"), dateOnly("2026-11-23")],
      todayIso: "2026-11-10",
      lockedMonthStarts: new Set(),
      leaveDates: new Set(),
      entries: [entry({ id: "ahead", localDate: "2026-11-25" })],
    });

    expect(built.map((week) => week.weekStart)).toEqual(["2026-11-23", "2026-11-09"]);
    expect(built[0]?.days.map((day) => day.isoDate)).toEqual(["2026-11-25"]);
  });

  it("sorts a day's entries by start time, newest first, with duration-only entries last", () => {
    expect(weeks[0]?.days[2]?.entries.map((item) => item.id)).toEqual(["mon-c", "mon-a", "mon-b"]);
  });

  it("carries the day flags", () => {
    expect(weeks[0]?.days[1]?.state).toBe("today");
    expect(weeks[1]?.days.find((day) => day.isoDate === "2026-11-06")?.onLeave).toBe(true);
  });

  it("names a public holiday on its day and keeps its entries", () => {
    const built = buildTimeDaysWeeks({
      weekStarts: [dateOnly("2026-10-26")],
      todayIso: "2026-11-10",
      lockedMonthStarts: new Set(),
      leaveDates: new Set(),
      holidays: new Map([["2026-11-01", ALL_SAINTS]]),
      entries: [entry({ id: "on-call", localDate: "2026-11-01", durationMinutes: 45 })],
    });
    const days = built[0]?.days ?? [];

    expect(days.find((day) => day.isoDate === "2026-11-01")).toMatchObject({
      holiday: ALL_SAINTS,
      totalMinutes: 45,
    });
    expect(days.filter((day) => day.holiday !== null)).toHaveLength(1);
    expect(weeks.every((week) => week.days.every((day) => day.holiday === null))).toBe(true);
  });
});

describe("getMemberTimeDays", () => {
  beforeEach(() => {
    timeEntryFindMany.mockReset();
    timeEntryFindMany.mockResolvedValue([]);
    timeEntryGroupBy.mockReset();
    timeEntryGroupBy.mockResolvedValue([]);
    timeEntryFindFirst.mockReset();
    timeEntryFindFirst.mockResolvedValue(null);
    holidaysInRange.mockReset();
    holidaysInRange.mockResolvedValue(new Map());
  });

  it("asks for the public holidays of every day it loads", async () => {
    timeEntryFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ localDate: dateOnly("2026-12-02") });
    holidaysInRange.mockResolvedValue(new Map([["2026-11-01", ALL_SAINTS]]));

    const page = await getMemberTimeDays({
      memberId: "member-1",
      endDay: dateOnly("2026-11-10"),
      weeks: 3,
      now: NOW,
    });

    // The window and the weeks ahead that still hold entries, as the entries are read.
    expect(holidaysInRange).toHaveBeenCalledWith("2026-10-26", "2026-12-06");
    const sunday = page.weeks
      .flatMap((week) => week.days)
      .find((day) => day.isoDate === "2026-11-01");
    expect(sunday?.holiday).toEqual(ALL_SAINTS);
  });

  it("keeps scrolling only while something was logged before the window", async () => {
    timeEntryFindFirst.mockResolvedValueOnce({ id: "older" });
    expect((await getMemberTimeDays({ memberId: "member-1", now: NOW })).hasEarlier).toBe(true);
    expect((await getMemberTimeDays({ memberId: "member-1", now: NOW })).hasEarlier).toBe(false);
    expect(timeEntryFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ localDate: { lt: dateOnly("2026-11-02") } }),
      }),
    );
  });

  it("covers two ISO weeks ending with today's and offers no next page", async () => {
    const days = await getMemberTimeDays({ memberId: "member-1", now: NOW });

    expect(days.rangeStart).toBe("2026-11-02");
    expect(days.rangeEnd).toBe("2026-11-15");
    expect(days.anchorDay).toBe("2026-11-10");
    expect(days.previousAnchor).toBe("2026-10-27");
    expect(days.nextAnchor).toBeNull();
    expect(days.weeks.map((week) => week.isoWeek)).toEqual([46, 45]);
  });

  it("adds later weeks that still hold entries to the page that holds today", async () => {
    timeEntryFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ localDate: dateOnly("2026-12-02") });

    const days = await getMemberTimeDays({ memberId: "member-1", now: NOW });

    expect(timeEntryFindFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ localDate: { gt: dateOnly("2026-11-15") } }),
        orderBy: { localDate: "desc" },
      }),
    );
    // Entries are read up to the end of the week that holds 2 December...
    expect(timeEntryFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          localDate: { gte: dateOnly("2026-11-02"), lte: dateOnly("2026-12-06") },
        }),
      }),
    );
    // ...while the window itself, which the picker and paging read, is unchanged.
    expect(days.rangeStart).toBe("2026-11-02");
    expect(days.rangeEnd).toBe("2026-11-15");
    expect(days.nextAnchor).toBeNull();
  });

  it("gives each day its own target: the schedule's hours, none on a weekend or a holiday", async () => {
    holidaysInRange.mockResolvedValue(new Map([["2026-11-06", ALL_SAINTS]]));

    const page = await getMemberTimeDays({ memberId: "member-1", now: NOW });
    const target = (isoDate: string) =>
      page.weeks.flatMap((week) => week.days).find((day) => day.isoDate === isoDate)?.targetMinutes;

    expect(target("2026-11-05")).toBe(240);
    expect(target("2026-11-06")).toBe(0);
    expect(target("2026-11-07")).toBe(0);
  });

  it("does not look ahead from an earlier page", async () => {
    await getMemberTimeDays({ memberId: "member-1", endDay: dateOnly("2026-10-20"), now: NOW });

    expect(timeEntryFindFirst).toHaveBeenCalledTimes(1);
  });

  it("reads a future anchor as today", async () => {
    const days = await getMemberTimeDays({
      memberId: "member-1",
      endDay: dateOnly("2027-01-04"),
      now: NOW,
    });

    expect(days.anchorDay).toBe("2026-11-10");
  });

  it("clamps the next page to today", async () => {
    const days = await getMemberTimeDays({
      memberId: "member-1",
      endDay: dateOnly("2026-10-30"),
      now: NOW,
    });

    expect(days.rangeStart).toBe("2026-10-19");
    expect(days.nextAnchor).toBe("2026-11-10");
  });

  it("loads one earlier week for the infinite scroll", async () => {
    const days = await getMemberTimeDays({
      memberId: "member-1",
      endDay: dateOnly("2026-11-01"),
      weeks: 1,
      now: NOW,
    });

    expect(days.weeks.map((week) => week.weekStart)).toEqual(["2026-10-26"]);
  });

  it("excludes declared entries at the query", async () => {
    await getMemberTimeDays({ memberId: "member-1", now: NOW });

    for (const call of [
      ...timeEntryFindMany.mock.calls,
      ...timeEntryFindFirst.mock.calls,
      ...timeEntryGroupBy.mock.calls,
    ]) {
      const args = call[0] as { where: { source?: { not?: string } } };
      expect(args.where.source).toEqual({ not: "DECLARED" });
    }
  });
});
