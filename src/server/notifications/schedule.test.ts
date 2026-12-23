import { describe, expect, it } from "vitest";
import {
  getInactiveDigestOccurrence,
  getInvoiceReminderOccurrence,
  getMonthEndLeaveReminderOccurrence,
  getWeekClosedOccurrence,
  getWeeklyOccurrence,
  getWeeklyReminderOccurrence,
} from "./schedule";

describe("notification schedules", () => {
  it("uses the company timezone for the weekly occurrence", () => {
    expect(
      getWeeklyOccurrence({
        now: new Date("2026-08-28T14:01:00.000Z"),
        timezone: "Europe/Budapest",
        weekday: 5,
        time: "16:00",
      }),
    ).toMatchObject({ key: "weekly-hours:2026-08-28" });
  });

  it("does not emit the weekly occurrence before the configured wall time", () => {
    expect(
      getWeeklyOccurrence({
        now: new Date("2026-08-28T13:59:00.000Z"),
        timezone: "Europe/Budapest",
        weekday: 5,
        time: "16:00",
      }),
    ).toBeNull();
  });

  it("treats three invoice reminder days as exactly 72 elapsed hours", () => {
    const approvedAt = new Date("2026-08-21T12:30:00.000Z");
    expect(
      getInvoiceReminderOccurrence({
        now: new Date("2026-08-24T12:29:59.999Z"),
        approvedAt,
        initialDelayHours: 72,
        repeatIntervalHours: 24,
      }),
    ).toBeNull();
    expect(
      getInvoiceReminderOccurrence({
        now: new Date("2026-08-24T12:30:00.000Z"),
        approvedAt,
        initialDelayHours: 72,
        repeatIntervalHours: 24,
      }),
    ).toBe(0);
  });

  it("advances invoice reminder occurrences at exact elapsed intervals", () => {
    expect(
      getInvoiceReminderOccurrence({
        now: new Date("2026-08-25T12:30:00.000Z"),
        approvedAt: new Date("2026-08-21T12:30:00.000Z"),
        initialDelayHours: 72,
        repeatIntervalHours: 24,
      }),
    ).toBe(1);
  });

  it.each([
    ["a 31-day month", "2026-10-30T08:00:00.000Z", "2026-10"],
    ["a 30-day month", "2026-09-29T07:00:00.000Z", "2026-09"],
    ["February in a common year", "2026-02-27T08:00:00.000Z", "2026-02"],
    ["February in a leap year", "2028-02-28T08:00:00.000Z", "2028-02"],
  ])("sends the leave reminder on the second-to-last day of %s", (_name, now, month) => {
    expect(
      getMonthEndLeaveReminderOccurrence({
        now: new Date(now),
        timezone: "Europe/Budapest",
        time: "09:00",
      }),
    ).toEqual({ key: `leave-month-end:${month}`, month });
  });

  it("does not send the leave reminder before 9:00 local time or on another day", () => {
    const at = (now: string) =>
      getMonthEndLeaveReminderOccurrence({
        now: new Date(now),
        timezone: "Europe/Budapest",
        time: "09:00",
      });

    // 08:59 in Budapest (UTC+1 in late October).
    expect(at("2026-10-30T07:59:00.000Z")).toBeNull();
    expect(at("2026-10-31T09:00:00.000Z")).toBeNull();
    expect(at("2026-10-29T09:00:00.000Z")).toBeNull();
  });

  it("sends the inactive member digest once, on the first workday of the month", () => {
    // New Year's Day is a Friday in 2027, so the first workday is Monday 4 January.
    const at = (now: string) =>
      getInactiveDigestOccurrence({
        now: new Date(now),
        timezone: "Europe/Budapest",
        time: "09:00",
        isWorkday: (date) =>
          date !== "2027-01-01" && ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()),
      });

    expect(at("2027-01-01T10:00:00.000Z")).toBeNull();
    expect(at("2027-01-02T10:00:00.000Z")).toBeNull();
    // 08:59 in Budapest.
    expect(at("2027-01-04T07:59:00.000Z")).toBeNull();
    expect(at("2027-01-04T08:00:00.000Z")).toEqual({
      key: "inactive-members:2027-01",
      today: "2027-01-04",
    });
    expect(at("2027-01-05T08:00:00.000Z")).toBeNull();
    expect(at("2027-02-01T08:00:00.000Z")).toMatchObject({ key: "inactive-members:2027-02" });
  });

  it("reads the day in the company time zone, not in UTC", () => {
    // 22:30 UTC on 29 March is already 00:30 on the 30th in Budapest (UTC+2 since the 29th).
    expect(
      getMonthEndLeaveReminderOccurrence({
        now: new Date("2026-03-29T22:30:00.000Z"),
        timezone: "Europe/Budapest",
        time: "00:00",
      }),
    ).toEqual({ key: "leave-month-end:2026-03", month: "2026-03" });
  });
});

describe("weekly lock schedules", () => {
  const GO_LIVE = new Date("2027-01-04T23:00:00.000Z");

  it("keeps the old Friday afternoon reminder until the new rhythm starts", () => {
    const friday = new Date("2026-12-18T15:00:00.000Z"); // 16:00 Budapest
    expect(
      getWeeklyReminderOccurrence({
        now: friday,
        companyTimezone: "Europe/Budapest",
        lockConfigured: true,
      }),
    ).toMatchObject({ kind: "legacy", key: "weekly-hours:2026-12-18" });
    expect(
      getWeeklyReminderOccurrence({
        now: new Date("2026-12-18T08:00:00.000Z"),
        companyTimezone: "Europe/Budapest",
        lockConfigured: true,
      }),
    ).toBeNull();
  });

  it("sends Friday 09:00 about this week and Monday 09:00 about last week from 1 January 2027", () => {
    const friday = getWeeklyReminderOccurrence({
      now: new Date("2027-01-01T08:00:00.000Z"),
      companyTimezone: "Europe/Budapest",
      lockConfigured: true,
    });
    expect(friday?.kind).toBe("friday");
    expect(friday?.weekStart.toISOString().slice(0, 10)).toBe("2026-12-28");

    const monday = getWeeklyReminderOccurrence({
      now: new Date("2027-01-04T08:30:00.000Z"),
      companyTimezone: "Europe/Budapest",
      lockConfigured: true,
    });
    expect(monday?.kind).toBe("monday");
    expect(monday?.weekStart.toISOString().slice(0, 10)).toBe("2026-12-28");
    expect(monday?.weekEnd.toISOString().slice(0, 10)).toBe("2027-01-03");

    expect(
      getWeeklyReminderOccurrence({
        now: new Date("2027-01-04T07:59:00.000Z"),
        companyTimezone: "Europe/Budapest",
        lockConfigured: true,
      }),
    ).toBeNull();
  });

  it("stays on the old reminder while the lock is switched off", () => {
    expect(
      getWeeklyReminderOccurrence({
        now: new Date("2027-01-08T15:00:00.000Z"),
        companyTimezone: "Europe/Budapest",
        lockConfigured: false,
      })?.kind,
    ).toBe("legacy");
  });

  it("summarises the week that closed at midnight, on Tuesday from 09:00, once the lock is live", () => {
    const first = getWeekClosedOccurrence({
      now: new Date("2027-01-05T08:00:00.000Z"),
      lockStartsAt: GO_LIVE,
    });
    expect(first?.key).toBe("week-closed:2026-12-28");
    expect(first?.weekEnd.toISOString().slice(0, 10)).toBe("2027-01-03");

    // Summer time: Tuesday 09:00 Budapest is 07:00 UTC.
    expect(
      getWeekClosedOccurrence({ now: new Date("2027-06-15T07:00:00.000Z"), lockStartsAt: GO_LIVE })
        ?.key,
    ).toBe("week-closed:2027-06-07");
    expect(
      getWeekClosedOccurrence({ now: new Date("2027-01-05T07:59:00.000Z"), lockStartsAt: GO_LIVE }),
    ).toBeNull();
    expect(
      getWeekClosedOccurrence({ now: new Date("2026-12-29T09:00:00.000Z"), lockStartsAt: GO_LIVE }),
    ).toBeNull();
    expect(
      getWeekClosedOccurrence({ now: new Date("2027-01-05T09:00:00.000Z"), lockStartsAt: null }),
    ).toBeNull();
  });
});
