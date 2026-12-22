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
  prisma: {
    transferredWorkday: { findMany: async () => [] },
    $transaction: async (run: (client: typeof tx) => unknown) => run(tx),
  },
}));

const holidays = vi.fn(async (): Promise<{ date: string; name: string }[]> => []);
vi.mock("@/src/server/leave/holidays", () => ({
  getPublicHolidaysInRange: () => holidays(),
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

  const leaveOn = (
    dayPart: "FULL" | "MORNING" | "AFTERNOON",
    startDate = "2027-01-05",
    endDate = startDate,
  ) => ({ type: "VACATION", startDate: date(startDate), endDate: date(endDate), dayPart });

  it("refuses a working day a full leave or two halves take", async () => {
    const input = { ...actor, memberId: "m1", date: "2027-01-05", start: 780, end: 1020 };

    tx.leave.findMany.mockResolvedValueOnce([leaveOn("FULL")]);
    await expect(setAttendanceDayOverride(input)).rejects.toBeInstanceOf(AttendanceOverrideError);

    tx.leave.findMany.mockResolvedValueOnce([leaveOn("MORNING"), leaveOn("AFTERNOON")]);
    await expect(setAttendanceDayOverride(input)).rejects.toMatchObject({ code: "ON_LEAVE" });
    expect(tx.attendanceDayOverride.upsert).not.toHaveBeenCalled();
  });

  it("takes the worked half of a half-leave day, but not hours that run into the half on leave", async () => {
    const input = { ...actor, memberId: "m1", date: "2027-01-05" };

    // A morning off a 9–17 day leaves 13–17; 13–18 stays out of the morning.
    tx.leave.findMany.mockResolvedValueOnce([leaveOn("MORNING")]);
    await expect(setAttendanceDayOverride({ ...input, start: 780, end: 1080 })).resolves.toEqual({
      date: "2027-01-05",
      start: 780,
      end: 1080,
    });

    tx.leave.findMany.mockResolvedValueOnce([leaveOn("MORNING")]);
    await expect(
      setAttendanceDayOverride({ ...input, start: 720, end: 1020 }),
    ).rejects.toMatchObject({ code: "LEAVE_HALF" });
    expect(tx.attendanceDayOverride.upsert).toHaveBeenCalledTimes(1);
  });

  it("takes work on a weekend or a holiday inside a vacation, which the leave never counted", async () => {
    // Friday 8 – Monday 11 January: the Saturday is free whatever the leave says.
    tx.leave.findMany.mockResolvedValueOnce([leaveOn("FULL", "2027-01-08", "2027-01-11")]);
    await expect(
      setAttendanceDayOverride({
        ...actor,
        memberId: "m1",
        date: "2027-01-09",
        start: 600,
        end: 840,
      }),
    ).resolves.toMatchObject({ start: 600, end: 840 });

    holidays.mockResolvedValueOnce([{ date: "2027-01-06", name: "Vízkereszt" }]);
    tx.leave.findMany.mockResolvedValueOnce([leaveOn("FULL", "2027-01-04", "2027-01-08")]);
    await expect(
      setAttendanceDayOverride({
        ...actor,
        memberId: "m1",
        date: "2027-01-06",
        start: 600,
        end: 840,
      }),
    ).resolves.toMatchObject({ start: 600, end: 840 });

    tx.leave.findMany.mockResolvedValueOnce([leaveOn("FULL", "2027-01-04", "2027-01-08")]);
    await expect(
      setAttendanceDayOverride({
        ...actor,
        memberId: "m1",
        date: "2027-01-07",
        start: 600,
        end: 840,
      }),
    ).rejects.toMatchObject({ code: "ON_LEAVE" });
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
