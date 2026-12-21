import { describe, expect, it } from "vitest";

import {
  buildOutOfOfficeEvent,
  buildSlackCancelledPost,
  buildSlackChangeNote,
  buildSlackPost,
  getCalendarEventId,
  type SyncedLeave,
} from "./content";

const week: SyncedLeave = {
  id: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
  memberName: "Eszter Anna",
  timezone: "Europe/Budapest",
  startDate: "2027-01-04",
  endDate: "2027-01-08",
  dayPart: "FULL",
  workdays: 5,
};

describe("calendar event id", () => {
  it("derives a base32hex id from the leave id, so a retry finds the same event", () => {
    const id = getCalendarEventId(week.id);
    expect(id).toBe("sh0f1e2d3c4b5a69788796a5b4c3d2e1f0");
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
  });
});

describe("out-of-office event", () => {
  it("blocks 08:00 on the first day to 18:00 on the last, in the member's zone", () => {
    expect(buildOutOfOfficeEvent(week, "en")).toEqual({
      summary: "Eszter Anna – OoO",
      start: { dateTime: "2027-01-04T08:00:00", timeZone: "Europe/Budapest" },
      end: { dateTime: "2027-01-08T18:00:00", timeZone: "Europe/Budapest" },
      declineMessage: "I'm out of office and will reply when I'm back.",
    });
  });

  it("blocks a morning 09:00–13:00 and an afternoon 13:00–17:00", () => {
    const day = { ...week, startDate: "2027-01-14", endDate: "2027-01-14" };
    const morning = buildOutOfOfficeEvent({ ...day, dayPart: "MORNING" }, "en");
    const afternoon = buildOutOfOfficeEvent({ ...day, dayPart: "AFTERNOON" }, "en");

    expect([morning.start.dateTime, morning.end.dateTime]).toEqual([
      "2027-01-14T09:00:00",
      "2027-01-14T13:00:00",
    ]);
    expect([afternoon.start.dateTime, afternoon.end.dateTime]).toEqual([
      "2027-01-14T13:00:00",
      "2027-01-14T17:00:00",
    ]);
  });

  it("names only the person, never the kind of leave", () => {
    expect(buildOutOfOfficeEvent(week, "hu").summary).toBe("Eszter Anna – OoO");
    expect(buildOutOfOfficeEvent(week, "hu").declineMessage).toBe(
      "Szabadságon vagyok, visszaérkezésem után válaszolok.",
    );
  });
});

describe("Slack post", () => {
  it("announces a multi-day leave with its workday count", () => {
    expect(buildSlackPost(week, { locale: "en", today: "2026-12-21" })).toBe(
      ":spiral_calendar_pad: *Eszter Anna* is out of office\nMon, Jan 4 – Fri, Jan 8, 2027 · 5 working days",
    );
  });

  it("gives a single day only its date", () => {
    const day = { ...week, startDate: "2027-01-13", endDate: "2027-01-13", workdays: 1 };
    expect(buildSlackPost(day, { locale: "en", today: "2026-12-21" })).toBe(
      ":spiral_calendar_pad: *Eszter Anna* is out of office\nWed, Jan 13, 2027",
    );
  });

  it("names a half day's hours", () => {
    const day = { ...week, startDate: "2027-01-15", endDate: "2027-01-15", workdays: 0.5 };
    expect(
      buildSlackPost({ ...day, dayPart: "AFTERNOON" }, { locale: "en", today: "2026-12-21" }),
    ).toBe(
      ":spiral_calendar_pad: *Eszter Anna* is out of office\nFri, Jan 15, 2027 · afternoon (13:00–17:00)",
    );
  });

  it("speaks in the past once the leave is over, e.g. a sick day recorded the day after", () => {
    const yesterday = { ...week, startDate: "2027-01-12", endDate: "2027-01-12", workdays: 1 };
    expect(buildSlackPost(yesterday, { locale: "en", today: "2027-01-13" })).toBe(
      ":spiral_calendar_pad: *Eszter Anna* was out of office\nTue, Jan 12, 2027",
    );
  });

  it("is still present tense on the leave's last day", () => {
    expect(buildSlackPost(week, { locale: "en", today: "2027-01-08" })).toContain(
      "is out of office",
    );
  });

  it("escapes Slack markup in a name", () => {
    expect(
      buildSlackPost({ ...week, memberName: "A <B> & C" }, { locale: "en", today: "2026-12-21" }),
    ).toContain("*A &lt;B&gt; &amp; C*");
  });

  it("has a Hungarian wording", () => {
    expect(buildSlackPost(week, { locale: "hu", today: "2026-12-21" })).toBe(
      ":spiral_calendar_pad: *Eszter Anna* távol van\n2027. jan. 4., H – 8., P · 5 munkanap",
    );
  });
});

describe("Slack post after a change", () => {
  it("strikes a cancelled leave through instead of deleting the post", () => {
    expect(buildSlackCancelledPost(week, "en")).toBe(
      "~:spiral_calendar_pad: Eszter Anna is out of office · Mon, Jan 4 – Fri, Jan 8, 2027~\n_Cancelled_",
    );
    expect(buildSlackCancelledPost(week, "hu")).toBe(
      "~:spiral_calendar_pad: Eszter Anna távol van · 2027. jan. 4., H – 8., P~\n_Visszavonva_",
    );
  });

  it("names the previous dates in the thread", () => {
    expect(buildSlackChangeNote(week, "en")).toBe(
      "_Dates updated (previously Mon, Jan 4 – Fri, Jan 8, 2027)_",
    );
    expect(buildSlackChangeNote(week, "hu")).toBe(
      "_Időpont módosítva (korábban: 2027. jan. 4., H – 8., P)_",
    );
  });
});
