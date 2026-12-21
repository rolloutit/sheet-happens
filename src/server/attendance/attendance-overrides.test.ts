import { beforeEach, describe, expect, it, vi } from "vitest";

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

const tx = {
  $queryRaw: vi.fn(async () => []),
  employmentSchedule: { findMany: vi.fn() },
  leave: { findMany: vi.fn() },
  attendanceDayOverride: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    delete: vi.fn(),
  },
  auditLog: { create: vi.fn() },
};

vi.mock("@/src/server/db/client", () => ({
  prisma: { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) },
}));

const { AttendanceOverrideError, clearAttendanceDayOverride, setAttendanceDayOverride } =
  await import("./attendance-overrides");

const actor = { actorMemberId: "admin-1", now: new Date("2027-01-20T10:00:00.000Z") };

beforeEach(() => {
  vi.clearAllMocks();
  tx.employmentSchedule.findMany.mockResolvedValue([
    {
      id: "p1",
      memberId: "m1",
      preset: "FULL_40",
      validFrom: date("2027-01-01"),
      validTo: null,
      needsReview: false,
    },
  ]);
  tx.leave.findMany.mockResolvedValue([]);
  tx.attendanceDayOverride.findUnique.mockResolvedValue(null);
});

describe("setAttendanceDayOverride", () => {
  it("stores the hours under the member lock and audits before and after", async () => {
    tx.attendanceDayOverride.findUnique.mockResolvedValueOnce({ startMinute: 480, endMinute: 960 });

    await setAttendanceDayOverride({
      ...actor,
      memberId: "m1",
      date: "2027-01-05",
      start: 420,
      end: 900,
    });

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.attendanceDayOverride.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { memberId_date: { memberId: "m1", date: date("2027-01-05") } },
        update: { startMinute: 420, endMinute: 900, updatedByMemberId: "admin-1" },
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "attendance.day_corrected",
        targetId: "m1",
        before: { date: "2027-01-05", start: 480, end: 960 },
        after: { date: "2027-01-05", start: 420, end: 900 },
      }),
    });
  });

  it.each([
    [600, 600],
    [700, 600],
    [-1, 600],
    [600, 1441],
    [600.5, 700],
  ])("refuses %s–%s", async (start, end) => {
    await expect(
      setAttendanceDayOverride({ ...actor, memberId: "m1", date: "2027-01-05", start, end }),
    ).rejects.toMatchObject({ code: "INVALID_TIME" });
    expect(tx.attendanceDayOverride.upsert).not.toHaveBeenCalled();
  });

  it("refuses a date that is not a calendar day or lies outside the record's years", async () => {
    for (const bad of ["2027-02-30", "2023-12-31", "5.1.2027"]) {
      await expect(
        setAttendanceDayOverride({ ...actor, memberId: "m1", date: bad, start: 480, end: 960 }),
      ).rejects.toMatchObject({ code: "INVALID_DATE" });
    }
  });

  it("refuses a day the person is not employed", async () => {
    await expect(
      setAttendanceDayOverride({
        ...actor,
        memberId: "m1",
        date: "2026-12-31",
        start: 480,
        end: 960,
      }),
    ).rejects.toMatchObject({ code: "NOT_EMPLOYED" });
  });

  it("refuses a day a full leave or two halves cover, but takes a half-leave day", async () => {
    const input = { ...actor, memberId: "m1", date: "2027-01-05", start: 780, end: 1020 };

    tx.leave.findMany.mockResolvedValueOnce([{ dayPart: "FULL" }]);
    await expect(setAttendanceDayOverride(input)).rejects.toBeInstanceOf(AttendanceOverrideError);

    tx.leave.findMany.mockResolvedValueOnce([{ dayPart: "MORNING" }, { dayPart: "AFTERNOON" }]);
    await expect(setAttendanceDayOverride(input)).rejects.toMatchObject({ code: "ON_LEAVE" });

    tx.leave.findMany.mockResolvedValueOnce([{ dayPart: "MORNING" }]);
    await expect(setAttendanceDayOverride(input)).resolves.toEqual({
      date: "2027-01-05",
      start: 780,
      end: 1020,
    });
  });
});

describe("clearAttendanceDayOverride", () => {
  it("deletes the correction and audits what it was", async () => {
    tx.attendanceDayOverride.findUnique.mockResolvedValueOnce({
      id: "o1",
      startMinute: 480,
      endMinute: 960,
    });

    await clearAttendanceDayOverride({ ...actor, memberId: "m1", date: "2027-01-05" });

    expect(tx.attendanceDayOverride.delete).toHaveBeenCalledWith({ where: { id: "o1" } });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "attendance.day_correction_removed",
        before: { date: "2027-01-05", start: 480, end: 960 },
      }),
    });
  });

  it("says so when there is nothing to take back", async () => {
    await expect(
      clearAttendanceDayOverride({ ...actor, memberId: "m1", date: "2027-01-05" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
