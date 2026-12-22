import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  member: { findFirst: vi.fn(async (): Promise<unknown> => ({ id: "member-1" })) },
  periodLock: { findFirst: vi.fn(async (): Promise<unknown> => null) },
  timeReopening: { create: vi.fn(async () => ({ id: "reopening-1" })) },
  auditLog: { create: vi.fn(async () => ({ id: "audit-1" })) },
}));

vi.mock("@/src/server/db/client", () => ({
  prisma: { ...tx, $transaction: (callback: (client: typeof tx) => unknown) => callback(tx) },
}));

const { openRejectedTimesheetMonth, reopenMemberTime } = await import("./reopenings");

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const NOW = new Date("2027-02-10T10:00:00.000Z");
const base = { actorMemberId: "admin-1", memberId: "member-1", now: NOW };

beforeAll(() => vi.stubEnv("TIME_LOCK_STARTS_AT", "2027-01-04T23:00:00.000Z"));
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => vi.clearAllMocks());

describe("reopening a member's closed time", () => {
  it("opens one week for 24 hours and audits who, what and why", async () => {
    await expect(
      reopenMemberTime({
        ...base,
        scope: { kind: "week", weekStart: day("2027-02-03") },
        reason: "  Órakorrekció céljából ",
      }),
    ).resolves.toEqual({ id: "reopening-1", closesAt: new Date("2027-02-11T10:00:00.000Z") });

    expect(tx.timeReopening.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          memberId: "member-1",
          fromDate: day("2027-02-01"),
          toDate: day("2027-02-07"),
          source: "ADMIN",
          reason: "Órakorrekció céljából",
          openedByMemberId: "admin-1",
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "time.reopened",
          after: expect.objectContaining({ memberId: "member-1", fromDate: "2027-02-01" }),
        }),
      }),
    );
  });

  it("opens only the calendar month's dates", async () => {
    await reopenMemberTime({
      ...base,
      scope: { kind: "month", monthStart: day("2027-01-15") },
      reason: "Korrekció",
    });
    expect(tx.timeReopening.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ fromDate: day("2027-01-01"), toDate: day("2027-01-31") }),
      }),
    );
  });

  it("requires a reason", async () => {
    await expect(
      reopenMemberTime({
        ...base,
        scope: { kind: "week", weekStart: day("2027-02-01") },
        reason: " ",
      }),
    ).rejects.toMatchObject({ code: "REASON_REQUIRED" });
  });

  it("refuses a week that has not closed yet", async () => {
    await expect(
      reopenMemberTime({
        ...base,
        scope: { kind: "week", weekStart: day("2027-02-08") },
        reason: "Korrekció",
      }),
    ).rejects.toMatchObject({ code: "NOTHING_CLOSED" });
  });

  it("sends a submitted month to the timesheet rejection instead", async () => {
    tx.periodLock.findFirst.mockResolvedValueOnce({ id: "lock-1" });
    await expect(
      reopenMemberTime({
        ...base,
        scope: { kind: "month", monthStart: day("2027-01-01") },
        reason: "Korrekció",
      }),
    ).rejects.toMatchObject({ code: "MONTH_SUBMITTED" });
    expect(tx.timeReopening.create).not.toHaveBeenCalled();
  });
});

describe("a timesheet rejection", () => {
  it("opens the rejected month for 24 hours", async () => {
    await openRejectedTimesheetMonth(tx as never, {
      memberId: "member-1",
      timesheetId: "timesheet-1",
      periodStart: day("2027-01-01"),
      actorMemberId: "admin-1",
      reason: "Hiányzik a 12-e",
      now: NOW,
    });
    expect(tx.timeReopening.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          source: "TIMESHEET_REJECTION",
          timesheetId: "timesheet-1",
          fromDate: day("2027-01-01"),
          toDate: day("2027-01-31"),
        }),
      }),
    );
  });

  it("writes nothing for an admin's timesheet, whose closed weeks were never shut to them", async () => {
    tx.member.findFirst.mockResolvedValueOnce({ role: "ADMIN" });
    await expect(
      openRejectedTimesheetMonth(tx as never, {
        memberId: "admin-2",
        timesheetId: "timesheet-1",
        periodStart: day("2027-01-01"),
        actorMemberId: "admin-1",
        reason: "Hiányzik",
        now: NOW,
      }),
    ).resolves.toBeNull();
    expect(tx.timeReopening.create).not.toHaveBeenCalled();
  });

  it("writes nothing while the month is still open on its own", async () => {
    await expect(
      openRejectedTimesheetMonth(tx as never, {
        memberId: "member-1",
        timesheetId: "timesheet-1",
        periodStart: day("2027-02-01"),
        actorMemberId: "admin-1",
        reason: "Hiányzik",
        now: new Date("2027-02-03T10:00:00.000Z"),
      }),
    ).resolves.toBeNull();
    expect(tx.timeReopening.create).not.toHaveBeenCalled();
  });
});
