import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  leave: { findMany: vi.fn() },
  publicHoliday: { findMany: vi.fn(async () => []) },
}));
const enqueueNotification = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@/src/server/db/client", () => ({ prisma: db }));
vi.mock("./delivery", () => ({ enqueueNotification }));

const { getSickNoteReminderOccurrence, monthEndOf, projectSickNoteReminders } =
  await import("./sick-note-reminders");

// December 2026: the 24th–26th are public holidays, the 31st is a Thursday.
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

  it("makes the last workday of the month the final call, and stops after it", () => {
    expect(stageOn("2026-12-31")).toBe("final");
    expect(stageOn("2027-01-04")).toBeUndefined();
  });

  it("prefers the final call to the welcome back when both fall on one day", () => {
    expect(stageOn("2026-12-31", "2026-12-28", "2026-12-30")).toBe("final");
  });

  it("still welcomes back a leave that ended on the month's last workday, into the next month", () => {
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
    expect(on("2026-12-31")).toMatchObject({ stage: "lastDay", deadline: "2027-01-31" });
    expect(on("2027-01-04")).toMatchObject({ stage: "returned", deadline: "2027-01-31" });
    expect(on("2027-01-05")?.stage).toBe("daily");
    expect(on("2027-02-01")).toBeNull();
  });

  it("names a single-day leave's day as its last day", () => {
    expect(stageOn("2026-12-15", "2026-12-15", "2026-12-15")).toBe("lastDay");
  });

  it("keeps asking for a leave that crosses into the next month until that month ends", () => {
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
      deadline: "2027-01-31",
    });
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
        metadata: expect.objectContaining({ stage: "returned", deadline: "2026-12-31" }),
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
