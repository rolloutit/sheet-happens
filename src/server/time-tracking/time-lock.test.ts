import { describe, expect, it, vi } from "vitest";

import {
  findLockedDates,
  getClosedThrough,
  getDateCutoff,
  getReopeningRange,
  getTimeLockStartsAt,
  getWeekCutoff,
  isDatePastCutoff,
} from "./time-lock";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const GO_LIVE = getTimeLockStartsAt({});

describe("the weekly time lock deadline", () => {
  it("goes live at Tuesday 5 January 2027, 00:00 Budapest", () => {
    expect(GO_LIVE?.toISOString()).toBe("2027-01-04T23:00:00.000Z");
  });

  it("reads TIME_LOCK_STARTS_AT: off disables it, an instant moves it", () => {
    expect(getTimeLockStartsAt({ TIME_LOCK_STARTS_AT: "off" })).toBeNull();
    expect(
      getTimeLockStartsAt({ TIME_LOCK_STARTS_AT: "2026-01-01T00:00:00Z" })?.toISOString(),
    ).toBe("2026-01-01T00:00:00.000Z");
    expect(getTimeLockStartsAt({ TIME_LOCK_STARTS_AT: "nonsense" })).toEqual(GO_LIVE);
  });

  it("closes a winter week at the following Tuesday 00:00 CET", () => {
    expect(getWeekCutoff(day("2027-01-04")).toISOString()).toBe("2027-01-11T23:00:00.000Z");
    // Any day of the week resolves to the same deadline.
    expect(getWeekCutoff(day("2027-01-10")).toISOString()).toBe("2027-01-11T23:00:00.000Z");
  });

  it("closes a summer week at Tuesday 00:00 CEST", () => {
    expect(getWeekCutoff(day("2027-06-07")).toISOString()).toBe("2027-06-14T22:00:00.000Z");
  });

  it("follows the clock change inside the week (last Sunday of March and of October)", () => {
    // Week 22–28 March 2027 springs forward on the Sunday; its deadline is already summer time.
    expect(getWeekCutoff(day("2027-03-22")).toISOString()).toBe("2027-03-29T22:00:00.000Z");
    // Week 25–31 October 2027 falls back on the Sunday; its deadline is winter time.
    expect(getWeekCutoff(day("2027-10-25")).toISOString()).toBe("2027-11-01T23:00:00.000Z");
  });

  it("never closes a date before go-live, then closes all of the past at once", () => {
    expect(getDateCutoff(day("2026-03-02"), GO_LIVE)).toEqual(GO_LIVE);
    expect(getDateCutoff(day("2027-01-04"), GO_LIVE)?.toISOString()).toBe(
      "2027-01-11T23:00:00.000Z",
    );
    expect(getClosedThrough(new Date("2027-01-04T22:59:59.000Z"), GO_LIVE)).toBeNull();
    expect(getClosedThrough(new Date("2027-01-04T23:00:00.000Z"), GO_LIVE)).toBe("2027-01-03");
    expect(isDatePastCutoff("2025-03-03", new Date("2027-01-05T08:00:00.000Z"), GO_LIVE)).toBe(
      true,
    );
  });

  it("keeps last week open through Monday and closes it at Monday 24:00 Budapest", () => {
    const mondayLate = new Date("2027-01-11T22:59:00.000Z"); // Monday 23:59 CET
    const tuesday = new Date("2027-01-11T23:00:00.000Z"); // Tuesday 00:00 CET
    expect(isDatePastCutoff("2027-01-10", mondayLate, GO_LIVE)).toBe(false);
    expect(isDatePastCutoff("2027-01-10", tuesday, GO_LIVE)).toBe(true);
    expect(isDatePastCutoff("2027-01-11", tuesday, GO_LIVE)).toBe(false);
    expect(getClosedThrough(mondayLate, GO_LIVE)).toBe("2027-01-03");
    expect(getClosedThrough(tuesday, GO_LIVE)).toBe("2027-01-10");
  });

  it("uses the Budapest instant for a member elsewhere", () => {
    // 15:00 on Monday in Los Angeles is already Tuesday 00:00 in Budapest.
    const now = new Date("2027-01-11T23:00:00.000Z");
    expect(isDatePastCutoff("2027-01-10", now, GO_LIVE)).toBe(true);
  });

  it("is off when the lock is switched off", () => {
    expect(getClosedThrough(new Date("2030-01-01T00:00:00.000Z"), null)).toBeNull();
    expect(getDateCutoff(day("2025-01-01"), null)).toBeNull();
  });
});

describe("reopening ranges", () => {
  it("covers a whole week from any of its days", () => {
    expect(getReopeningRange({ kind: "week", weekStart: day("2027-02-03") })).toEqual({
      fromDate: day("2027-02-01"),
      toDate: day("2027-02-07"),
    });
  });

  it("covers only the calendar month's own dates", () => {
    expect(getReopeningRange({ kind: "month", monthStart: day("2027-02-01") })).toEqual({
      fromDate: day("2027-02-01"),
      toDate: day("2027-02-28"),
    });
  });
});

describe("findLockedDates", () => {
  const now = new Date("2027-02-10T10:00:00.000Z"); // Wednesday; closed through Sunday 7 Feb

  function db(
    reopenings: { fromDate: Date; toDate: Date; openedAt: Date; closesAt: Date }[],
    actorRole: "ADMIN" | "MEMBER" = "MEMBER",
  ) {
    return {
      timeReopening: { findMany: vi.fn(async () => reopenings) },
      member: { findUnique: vi.fn(async () => ({ role: actorRole })) },
    };
  }

  it("locks nothing for an admin, whoever the time belongs to", async () => {
    const reader = db([], "ADMIN");
    const locked = await findLockedDates(reader as never, {
      memberId: "member-1",
      actorMemberId: "admin-1",
      dates: ["2027-01-31", "2027-02-07"],
      now,
      startsAt: GO_LIVE,
    });
    expect(locked.size).toBe(0);
    expect(reader.member.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "admin-1" } }),
    );
  });

  it("asks nothing when every date is still open", async () => {
    const reader = db([]);
    const locked = await findLockedDates(reader as never, {
      memberId: "member-1",
      actorMemberId: "member-1",
      dates: ["2027-02-08", "2027-02-10"],
      now,
      startsAt: GO_LIVE,
    });
    expect(locked.size).toBe(0);
    expect(reader.timeReopening.findMany).not.toHaveBeenCalled();
    expect(reader.member.findUnique).not.toHaveBeenCalled();
  });

  it("returns the closed dates no live reopening covers", async () => {
    const reader = db([
      {
        fromDate: day("2027-02-01"),
        toDate: day("2027-02-07"),
        openedAt: new Date("2027-02-10T08:00:00.000Z"),
        closesAt: new Date("2027-02-11T08:00:00.000Z"),
      },
    ]);
    const locked = await findLockedDates(reader as never, {
      memberId: "member-1",
      actorMemberId: "member-1",
      dates: ["2027-01-31", "2027-02-01", "2027-02-07", "2027-02-08"],
      now,
      startsAt: GO_LIVE,
    });
    expect([...locked]).toEqual(["2027-01-31"]);
  });

  it("ignores a reopening that has lapsed", async () => {
    const reader = db([
      {
        fromDate: day("2027-02-01"),
        toDate: day("2027-02-07"),
        openedAt: new Date("2027-02-08T08:00:00.000Z"),
        closesAt: new Date("2027-02-09T08:00:00.000Z"),
      },
    ]);
    const locked = await findLockedDates(reader as never, {
      memberId: "member-1",
      actorMemberId: "member-1",
      dates: ["2027-02-03"],
      now,
      startsAt: GO_LIVE,
    });
    expect([...locked]).toEqual(["2027-02-03"]);
  });
});
