import { beforeEach, describe, expect, it, vi } from "vitest";

const db = {
  transferredWorkday: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  employmentSchedule: { findMany: vi.fn() },
  member: { findMany: vi.fn() },
  leave: { findMany: vi.fn() },
  attendanceDayOverride: { findMany: vi.fn(async () => []) },
  attendanceMonthSnapshot: { findMany: vi.fn(), upsert: vi.fn() },
  auditLog: { create: vi.fn() },
};

vi.mock("@/src/server/db/client", () => ({ prisma: db }));
vi.mock("@/src/server/leave/holidays", () => ({
  getHolidayCoverage: vi.fn(async () => ({
    holidays: [{ date: "2027-01-01", localName: "Újév", name: "New Year's Day" }],
    missingYears: [],
  })),
}));

const {
  AttendanceError,
  acknowledgeAttendanceMonth,
  getAttendanceOverview,
  parseAttendancePeriod,
} = await import("./attendance");
const { hashAttendanceMonth } = await import("./attendance-month");
const { getHolidayCoverage } = await import("@/src/server/leave/holidays");

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

function seed(leaves: Array<{ startDate: string; endDate: string }> = []) {
  db.employmentSchedule.findMany.mockImplementation(async (args: { distinct?: unknown }) =>
    args.distinct
      ? [{ memberId: "m1" }]
      : [
          {
            id: "p1",
            memberId: "m1",
            preset: "FULL_40",
            validFrom: date("2020-01-01"),
            validTo: null,
            needsReview: false,
          },
        ],
  );
  db.member.findMany.mockResolvedValue([{ id: "m1", firstName: "Kitti", lastName: "Szabó" }]);
  db.leave.findMany.mockResolvedValue(
    leaves.map((leave) => ({
      memberId: "m1",
      type: "VACATION",
      startDate: date(leave.startDate),
      endDate: date(leave.endDate),
      dayPart: "FULL",
    })),
  );
}

describe("parseAttendancePeriod", () => {
  it("accepts a year with sorted, unique months from a query string", () => {
    expect(parseAttendancePeriod("2027", "3,1,3")).toEqual({ year: 2027, months: [1, 3] });
  });

  it.each([
    ["2027", ""],
    ["2027", "0"],
    ["2027", "13"],
    ["nope", "1"],
    ["1999", "1"],
  ])("refuses year %s with months %s", (year, months) => {
    expect(() => parseAttendancePeriod(year, months)).toThrow(AttendanceError);
  });
});

describe("attendance acknowledgement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });

  it("reports a month with no snapshot as never acknowledged", async () => {
    db.attendanceMonthSnapshot.findMany.mockResolvedValue([]);
    const overview = await getAttendanceOverview({ year: 2027, months: [1] });

    expect(overview.months[0]!.acknowledged).toBeNull();
    expect(overview.months[0]!.month.members).toHaveLength(1);
  });

  it("lists the changes since the acknowledged record", async () => {
    const before = (await getAttendanceOverview({ year: 2027, months: [1] })).months[0]!;
    db.attendanceMonthSnapshot.findMany.mockResolvedValue([
      {
        month: 1,
        payload: before.month,
        payloadHash: before.hash,
        acknowledgedAt: new Date("2027-02-01T10:00:00Z"),
        acknowledgedBy: { displayName: "Admin User" },
      },
    ]);
    seed([{ startDate: "2027-01-05", endDate: "2027-01-05" }]);

    const after = (await getAttendanceOverview({ year: 2027, months: [1] })).months[0]!;

    expect(after.acknowledged).toMatchObject({ changed: true, byName: "Admin User" });
    expect(after.acknowledged!.changes).toEqual([
      expect.objectContaining({
        date: "2027-01-05",
        after: { kind: "leave", leave: "vacation" },
      }),
    ]);
  });

  it("stores the live record and audits it when the shown hash still matches", async () => {
    const live = await getAttendanceOverview({ year: 2027, months: [1] });
    const hash = hashAttendanceMonth(live.months[0]!.month);

    await acknowledgeAttendanceMonth({
      year: 2027,
      month: 1,
      expectedHash: hash,
      actorMemberId: "admin-1",
    });

    expect(db.attendanceMonthSnapshot.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { year_month: { year: 2027, month: 1 } },
        update: expect.objectContaining({ payloadHash: hash, acknowledgedByMemberId: "admin-1" }),
      }),
    );
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "attendance.acknowledged",
        targetType: "attendance",
        targetId: "2027-01",
      }),
    });
  });

  it("refuses to acknowledge while the holiday calendar is unavailable, and stores nothing", async () => {
    vi.mocked(getHolidayCoverage).mockResolvedValueOnce({ holidays: [], missingYears: [2027] });
    const live = await getAttendanceOverview({ year: 2027, months: [1] });
    vi.mocked(getHolidayCoverage).mockResolvedValueOnce({ holidays: [], missingYears: [2027] });

    // Even the hash of exactly what the page showed is not enough.
    await expect(
      acknowledgeAttendanceMonth({
        year: 2027,
        month: 1,
        expectedHash: live.months[0]!.hash,
        actorMemberId: "admin-1",
      }),
    ).rejects.toMatchObject({ code: "HOLIDAYS_UNAVAILABLE" });
    expect(db.attendanceMonthSnapshot.upsert).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it("refuses to acknowledge a record that changed after the page was rendered", async () => {
    await expect(
      acknowledgeAttendanceMonth({
        year: 2027,
        month: 1,
        expectedHash: "stale",
        actorMemberId: "admin-1",
      }),
    ).rejects.toMatchObject({ code: "STALE" });
    expect(db.attendanceMonthSnapshot.upsert).not.toHaveBeenCalled();
  });
});
