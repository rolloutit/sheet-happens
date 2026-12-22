import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  leave: { findMany: vi.fn() },
  transferredWorkday: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  publicHoliday: { findMany: vi.fn(async () => []) },
}));
const enqueueNotification = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@/src/server/db/client", () => ({ prisma: db }));
vi.mock("./delivery", () => ({ enqueueNotification }));

const { getSickNoteReminderOccurrence, monthEndOf, projectSickNoteReminders, sickNoteDeadlineOf } =
  await import("./sick-note-reminders");

// December 2026: the 24th–26th are public holidays, the 31st is a Thursday. 6 January 2027, the
// deadline for December's notes, is a Wednesday.
const holidays = new Set(["2026-12-24", "2026-12-25", "2026-12-26"]);
const isWorkday = (date: string) => {
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidays.has(date);
};

function stageOn(today: string, startDate = "2026-12-07", endDate = "2026-12-11") {
  return getSickNoteReminderOccurrence({ leaveId: "leave-1", startDate, endDate, today, isWorkday })
    ?.stage;
}

describe("getSickNoteReminderOccurrence", () => {
  it("says nothing before the leave starts", () => {
    expect(stageOn("2026-12-06")).toBeUndefined();
  });

  it("asks once while the leave runs, and again on its last day", () => {
    expect(stageOn("2026-12-07")).toBe("started");
    // The same key every day of the illness: the dispatcher enqueues it only once.
    expect(
      getSickNoteReminderOccurrence({
        leaveId: "leave-1",
        startDate: "2026-12-07",
        endDate: "2026-12-11",
        today: "2026-12-09",
        isWorkday,
      })?.key,
    ).toBe("sick-note:leave-1:started");
    expect(stageOn("2026-12-11")).toBe("lastDay");
  });

  it("welcomes the employee back on their first workday, then reminds every workday", () => {
    // Friday the 11th was the last day: the weekend is skipped, Monday is the first day back.
    expect(stageOn("2026-12-12")).toBeUndefined();
    expect(stageOn("2026-12-13")).toBeUndefined();
    expect(stageOn("2026-12-14")).toBe("returned");
    expect(stageOn("2026-12-15")).toBe("daily");
    expect(stageOn("2026-12-24")).toBeUndefined();
  });

  it("keeps asking past the month end, makes the 6th of the next month the final call, and stops after it", () => {
    expect(stageOn("2026-12-31")).toBe("daily");
    expect(stageOn("2027-01-05")).toBe("daily");
    expect(
      getSickNoteReminderOccurrence({
        leaveId: "leave-1",
        startDate: "2026-12-07",
        endDate: "2026-12-11",
        today: "2027-01-06",
        isWorkday,
      }),
    ).toEqual({ stage: "final", key: "sick-note:leave-1:2027-01-06", deadline: "2027-01-06" });
    expect(stageOn("2027-01-07")).toBeUndefined();
  });

  it("makes the last workday before the deadline the final call when the 6th is a day off", () => {
    // 6 February 2027 is a Saturday: Friday the 5th is the last chance for January's leave.
    expect(stageOn("2027-02-05", "2027-01-11", "2027-01-15")).toBe("final");
    expect(stageOn("2027-02-04", "2027-01-11", "2027-01-15")).toBe("daily");
    expect(stageOn("2027-02-08", "2027-01-11", "2027-01-15")).toBeUndefined();
  });

  it("prefers the final call to the welcome back when both fall on one day", () => {
    // Off from the 1st to the 5th of January: back on the 6th, which is also the deadline.
    const late = (date: string) =>
      isWorkday(date) && !(date >= "2027-01-01" && date <= "2027-01-05");
    expect(
      getSickNoteReminderOccurrence({
        leaveId: "leave-1",
        startDate: "2026-12-28",
        endDate: "2026-12-31",
        today: "2027-01-06",
        isWorkday: late,
      })?.stage,
    ).toBe("final");
  });

  it("never stops before the employee is back, should that be after the 6th", () => {
    const late = (date: string) =>
      isWorkday(date) && !(date >= "2027-01-01" && date <= "2027-01-07");
    const occurrence = getSickNoteReminderOccurrence({
      leaveId: "leave-1",
      startDate: "2026-12-28",
      endDate: "2026-12-31",
      today: "2027-01-08",
      isWorkday: late,
    });
    expect(occurrence).toMatchObject({ stage: "final", deadline: "2027-01-08" });
  });

  it("still welcomes back a leave that ended on the month's last workday, in the next month", () => {
    // Thursday the 31st is the last day; Friday 1 January is a holiday, Monday the 4th is back.
    const january = (date: string) => isWorkday(date) && date !== "2027-01-01";
    const on = (today: string) =>
      getSickNoteReminderOccurrence({
        leaveId: "leave-3",
        startDate: "2026-12-29",
        endDate: "2026-12-31",
        today,
        isWorkday: january,
      });
    expect(on("2026-12-31")).toMatchObject({ stage: "lastDay", deadline: "2027-01-06" });
    expect(on("2027-01-04")).toMatchObject({ stage: "returned", deadline: "2027-01-06" });
    expect(on("2027-01-05")?.stage).toBe("daily");
    expect(on("2027-01-06")?.stage).toBe("final");
    expect(on("2027-01-07")).toBeNull();
  });

  it("names a single-day leave's day as its last day", () => {
    expect(stageOn("2026-12-15", "2026-12-15", "2026-12-15")).toBe("lastDay");
  });

  it("takes the deadline of a leave that crosses into the next month from the month it ends in", () => {
    const occurrence = getSickNoteReminderOccurrence({
      leaveId: "leave-2",
      startDate: "2026-12-29",
      endDate: "2027-01-05",
      today: "2027-01-07",
      isWorkday: () => true,
    });
    expect(occurrence).toEqual({
      stage: "daily",
      key: "sick-note:leave-2:2027-01-07",
      deadline: "2027-02-06",
    });
  });

  it("puts the deadline on the 6th of the following month, across the year end", () => {
    expect(sickNoteDeadlineOf("2026-12-11")).toBe("2027-01-06");
    expect(sickNoteDeadlineOf("2027-01-31")).toBe("2027-02-06");
  });

  it("finds the month end, February included", () => {
    expect(monthEndOf("2027-02-10")).toBe("2027-02-28");
    expect(monthEndOf("2028-02-10")).toBe("2028-02-29");
  });
});

describe("projectSickNoteReminders", () => {
  const rule = { type: "SICK_NOTE_REMINDER" as const, emailEnabled: true, inAppEnabled: true };
  // 09:30 in Budapest on Monday 14 December 2026.
  const now = new Date("2026-12-14T08:30:00.000Z");

  beforeEach(() => {
    enqueueNotification.mockClear();
    db.leave.findMany.mockReset();
    db.leave.findMany.mockResolvedValue([
      {
        id: "leave-1",
        startDate: new Date("2026-12-07T00:00:00.000Z"),
        endDate: new Date("2026-12-11T00:00:00.000Z"),
        member: { id: "member-1", email: "anna@example.com", locale: "hu" },
      },
    ]);
  });

  it("enqueues today's reminder for a sick leave without its note", async () => {
    await expect(
      projectSickNoteReminders({ now, companyTimezone: "Europe/Budapest", rule }),
    ).resolves.toBe(1);

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "SICK_NOTE_REMINDER",
        idempotencyKey: "sick-note:leave-1:2026-12-14:member-1",
        recipient: { memberId: "member-1", email: "anna@example.com", locale: "hu" },
        metadata: expect.objectContaining({ stage: "returned", deadline: "2027-01-06" }),
      }),
    );
    // Only sick leave without a live note, of active employees, ending last month or later.
    expect(db.leave.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          type: "SICK",
          deletedAt: null,
          endDate: { gte: new Date("2026-11-01T00:00:00.000Z") },
        }),
      }),
    );
  });

  it("waits for nine in the morning", async () => {
    await expect(
      projectSickNoteReminders({
        now: new Date("2026-12-14T07:59:00.000Z"),
        companyTimezone: "Europe/Budapest",
        rule,
      }),
    ).resolves.toBe(0);
    expect(db.leave.findMany).not.toHaveBeenCalled();
  });

  it("does nothing when both channels are off", async () => {
    await expect(
      projectSickNoteReminders({
        now,
        companyTimezone: "Europe/Budapest",
        rule: { ...rule, emailEnabled: false, inAppEnabled: false },
      }),
    ).resolves.toBe(0);
    expect(db.leave.findMany).not.toHaveBeenCalled();
  });
});
