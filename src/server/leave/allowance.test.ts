import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/src/server/db/client", () => ({
  prisma: { transferredWorkday: { findMany: async () => [] } },
}));

const { assessLeaveAllowance } = await import("./allowance");

const fullTime = [{ preset: "FULL_40" as const, validFrom: "2020-01-01", validTo: null }];
const known2027 = new Map([[2027, { dates: ["2027-01-01"], known: true }]]);

function vacation(startDate: string, endDate: string, dayPart: "FULL" | "MORNING" = "FULL") {
  return { type: "VACATION" as const, startDate, endDate, dayPart };
}

function fakeTx(input: {
  allowanceHalfDays: number | null | Record<number, number>;
  booked?: Array<[string, string] | [string, string, "FULL" | "MORNING" | "AFTERNOON"]>;
  /** A payslip statement of the member, per year, as the table stores it (half days). */
  statements?: Array<{
    year: number;
    asOfMonth: string;
    totalHalfDays: number;
    usedHalfDays: number;
    availableHalfDays: number;
  }>;
}) {
  const allowances =
    input.allowanceHalfDays === null
      ? []
      : typeof input.allowanceHalfDays === "number"
        ? [{ year: 2027, halfDays: input.allowanceHalfDays }]
        : Object.entries(input.allowanceHalfDays).map(([year, halfDays]) => ({
            year: Number(year),
            halfDays,
          }));
  return {
    leaveAllowance: { findMany: vi.fn(async () => allowances) },
    leaveBalanceStatement: {
      findMany: vi.fn(async (args: { where: { year: number } }) =>
        (input.statements ?? [])
          .filter((statement) => statement.year === args.where.year)
          .map((statement, index) => ({
            memberId: "member-1",
            payslipId: `payslip-${index}`,
            ...statement,
            asOfMonth: new Date(`${statement.asOfMonth}T00:00:00.000Z`),
          })),
      ),
    },
    leave: {
      findMany: vi.fn(async () =>
        (input.booked ?? []).map(([start, end, dayPart]) => ({
          startDate: new Date(`${start}T00:00:00.000Z`),
          endDate: new Date(`${end}T00:00:00.000Z`),
          dayPart: dayPart ?? "FULL",
        })),
      ),
    },
  };
}

async function assess(
  tx: ReturnType<typeof fakeTx>,
  leave: ReturnType<typeof vacation>,
  options: {
    actorIsAdmin?: boolean;
    confirmedOverage?: Array<{ year: number; halfDays: number }>;
    holidays?: Map<number, { dates: string[]; known: boolean }>;
    schedule?: Array<{
      preset: "FULL_40" | "PART_32" | "PART_30" | "PART_20";
      validFrom: string;
      validTo: string | null;
    }>;
    excludeLeaveId?: string;
  } = {},
) {
  return assessLeaveAllowance(tx as never, {
    memberId: "member-1",
    leave,
    excludeLeaveId: options.excludeLeaveId,
    schedule: options.schedule ?? fullTime,
    holidaysByYear: options.holidays ?? known2027,
    actorIsAdmin: options.actorIsAdmin ?? false,
    confirmedOverage: options.confirmedOverage,
  });
}

describe("assessLeaveAllowance", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lets a leave that fits through without warnings", async () => {
    // 4 January to 8 January 2027: five workdays against 10 days, 3 already booked.
    const tx = fakeTx({ allowanceHalfDays: 20, booked: [["2027-02-01", "2027-02-03"]] });
    await expect(assess(tx, vacation("2027-01-04", "2027-01-08"))).resolves.toEqual({
      warnings: [],
      overages: [],
    });
  });

  it("refuses an employee going over, with the overage per year", async () => {
    const tx = fakeTx({ allowanceHalfDays: 10, booked: [["2027-02-01", "2027-02-03"]] });
    await expect(assess(tx, vacation("2027-01-04", "2027-01-08"))).rejects.toMatchObject({
      code: "OVER_ALLOWANCE",
      overages: [{ year: 2027, halfDays: 6 }],
    });
  });

  it("asks an admin to confirm, then accepts the confirmed overage but not a larger one", async () => {
    const tx = fakeTx({ allowanceHalfDays: 10, booked: [["2027-02-01", "2027-02-03"]] });
    const leave = vacation("2027-01-04", "2027-01-08");

    await expect(assess(tx, leave, { actorIsAdmin: true })).rejects.toMatchObject({
      code: "OVER_ALLOWANCE_CONFIRM",
    });
    await expect(
      assess(tx, leave, { actorIsAdmin: true, confirmedOverage: [{ year: 2027, halfDays: 6 }] }),
    ).resolves.toEqual({ warnings: [], overages: [{ year: 2027, halfDays: 6 }] });
    await expect(
      assess(tx, leave, { actorIsAdmin: true, confirmedOverage: [{ year: 2027, halfDays: 4 }] }),
    ).rejects.toMatchObject({ code: "OVER_ALLOWANCE_CONFIRM" });
  });

  it("ignores an employee's confirmation", async () => {
    const tx = fakeTx({ allowanceHalfDays: 0 });
    await expect(
      assess(tx, vacation("2027-01-04", "2027-01-04"), {
        confirmedOverage: [{ year: 2027, halfDays: 99 }],
      }),
    ).rejects.toMatchObject({ code: "OVER_ALLOWANCE" });
  });

  it("warns instead of blocking when no allowance is set", async () => {
    const tx = fakeTx({ allowanceHalfDays: null });
    await expect(assess(tx, vacation("2027-01-04", "2027-01-08"))).resolves.toEqual({
      warnings: [{ code: "ALLOWANCE_UNSET", year: 2027 }],
      overages: [],
    });
  });

  it("warns when holidays are unknown and the upper bound does not fit", async () => {
    const unknown = new Map([[2027, { dates: [], known: false }]]);
    const tx = fakeTx({ allowanceHalfDays: 8 });
    await expect(
      assess(tx, vacation("2027-01-04", "2027-01-08"), { holidays: unknown }),
    ).resolves.toEqual({ warnings: [{ code: "HOLIDAYS_UNAVAILABLE", year: 2027 }], overages: [] });
    await expect(
      assess(tx, vacation("2027-01-04", "2027-01-07"), { holidays: unknown }),
    ).resolves.toEqual({ warnings: [], overages: [] });
  });

  it("never checks sick leave or years before enforcement", async () => {
    const tx = fakeTx({ allowanceHalfDays: 0 });
    await expect(
      assess(tx, { ...vacation("2027-01-04", "2027-01-08"), type: "SICK" as never }),
    ).resolves.toEqual({ warnings: [], overages: [] });
    await expect(assess(tx, vacation("2026-12-14", "2026-12-18"))).resolves.toEqual({
      warnings: [],
      overages: [],
    });
    expect(tx.leaveAllowance.findMany).not.toHaveBeenCalled();
  });

  it("charges a leave across New Year to each year's own allowance", async () => {
    // 27-31 December 2027 are five workdays; 3-7 January 2028 another five (1 January is a Saturday).
    const holidays = new Map([
      [2027, { dates: ["2027-12-24", "2027-12-25", "2027-12-26"], known: true }],
      [2028, { dates: ["2028-01-01"], known: true }],
    ]);
    const leave = vacation("2027-12-27", "2028-01-07");

    await expect(
      assess(fakeTx({ allowanceHalfDays: { 2027: 10, 2028: 10 } }), leave, { holidays }),
    ).resolves.toEqual({ warnings: [], overages: [] });
    // Only 2027 is short, by one day: 2028's spare days do not cover it.
    await expect(
      assess(fakeTx({ allowanceHalfDays: { 2027: 8, 2028: 40 } }), leave, { holidays }),
    ).rejects.toMatchObject({ code: "OVER_ALLOWANCE", overages: [{ year: 2027, halfDays: 2 }] });
  });

  it("warns about the unset year of a split leave and still checks the other one", async () => {
    const holidays = new Map([
      [2027, { dates: [], known: true }],
      [2028, { dates: ["2028-01-01"], known: true }],
    ]);
    await expect(
      assess(fakeTx({ allowanceHalfDays: { 2027: 4 } }), vacation("2027-12-27", "2028-01-07"), {
        holidays,
      }),
    ).rejects.toMatchObject({ code: "OVER_ALLOWANCE", overages: [{ year: 2027, halfDays: 6 }] });
    await expect(
      assess(fakeTx({ allowanceHalfDays: { 2027: 10 } }), vacation("2027-12-27", "2028-01-07"), {
        holidays,
      }),
    ).resolves.toEqual({ warnings: [{ code: "ALLOWANCE_UNSET", year: 2028 }], overages: [] });
  });

  it("counts a half day as half, against booked half days too", async () => {
    // Monday 4 January 2027, morning only.
    const halfDay = vacation("2027-01-04", "2027-01-04", "MORNING");
    await expect(assess(fakeTx({ allowanceHalfDays: 1 }), halfDay)).resolves.toEqual({
      warnings: [],
      overages: [],
    });
    await expect(
      assess(
        fakeTx({ allowanceHalfDays: 2, booked: [["2027-01-05", "2027-01-05", "AFTERNOON"]] }),
        halfDay,
      ),
    ).resolves.toEqual({ warnings: [], overages: [] });
    await expect(
      assess(
        fakeTx({ allowanceHalfDays: 1, booked: [["2027-01-05", "2027-01-05", "AFTERNOON"]] }),
        halfDay,
      ),
    ).rejects.toMatchObject({ code: "OVER_ALLOWANCE", overages: [{ year: 2027, halfDays: 1 }] });
  });

  it("counts by the member's schedule: a Friday off is not charged", async () => {
    const fridayOff = [{ preset: "PART_32" as const, validFrom: "2020-01-01", validTo: null }];
    // Monday 4 to Friday 8 January 2027 is four scheduled days on a 32-hour week.
    const week = vacation("2027-01-04", "2027-01-08");
    await expect(
      assess(fakeTx({ allowanceHalfDays: 8 }), week, { schedule: fridayOff }),
    ).resolves.toEqual({ warnings: [], overages: [] });
    // The same week is five days for a full-time member, one more than the allowance.
    await expect(assess(fakeTx({ allowanceHalfDays: 8 }), week)).rejects.toMatchObject({
      code: "OVER_ALLOWANCE",
      overages: [{ year: 2027, halfDays: 2 }],
    });
  });

  it("charges a four-hours-a-day part-timer a whole day per scheduled day", async () => {
    const twentyHours = [{ preset: "PART_20" as const, validFrom: "2020-01-01", validTo: null }];
    await expect(
      assess(fakeTx({ allowanceHalfDays: 8 }), vacation("2027-01-04", "2027-01-08"), {
        schedule: twentyHours,
      }),
    ).rejects.toMatchObject({ code: "OVER_ALLOWANCE", overages: [{ year: 2027, halfDays: 2 }] });
  });

  it("does not charge days before the employment started", async () => {
    // Hired on Wednesday 6 January 2027: only Wednesday to Friday count.
    const hired = [{ preset: "FULL_40" as const, validFrom: "2027-01-06", validTo: null }];
    await expect(
      assess(fakeTx({ allowanceHalfDays: 6 }), vacation("2027-01-04", "2027-01-08"), {
        schedule: hired,
      }),
    ).resolves.toEqual({ warnings: [], overages: [] });
  });

  it("leaves the edited leave out of what is already booked", async () => {
    const tx = fakeTx({ allowanceHalfDays: 10 });
    await assess(tx, vacation("2027-01-04", "2027-01-08"), { excludeLeaveId: "leave-1" });
    expect(tx.leave.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { not: "leave-1" },
          deletedAt: null,
          type: "VACATION",
        }),
      }),
    );

    const fresh = fakeTx({ allowanceHalfDays: 10 });
    await assess(fresh, vacation("2027-01-04", "2027-01-08"));
    expect(fresh.leave.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.not.objectContaining({ id: expect.anything() }) }),
    );
  });
  describe("with a payslip statement", () => {
    // The payslip of February 2027 says 33 days in total and 11 used: 66 and 22 half days.
    const february = {
      year: 2027,
      asOfMonth: "2027-02-01",
      totalHalfDays: 66,
      usedHalfDays: 22,
      availableHalfDays: 44,
    };

    it("charges the statement's used days plus only what is recorded after its month", async () => {
      // January leave (5 days) is inside the statement and never counted again; the 3 March days
      // recorded after it are. 22 + 6 + a 2-day request = 34 of 66 half days.
      const tx = fakeTx({
        allowanceHalfDays: 66,
        statements: [february],
        booked: [
          ["2027-01-04", "2027-01-08"],
          ["2027-03-01", "2027-03-03"],
        ],
      });
      await expect(assess(tx, vacation("2027-03-08", "2027-03-09"))).resolves.toEqual({
        warnings: [],
        overages: [],
      });
    });

    it("refuses going over once the statement's used days are counted", async () => {
      // 64 of 66 half days used by the payslip: a 2-day request (4 half days) is 2 over.
      const tx = fakeTx({
        allowanceHalfDays: 66,
        statements: [{ ...february, usedHalfDays: 64, availableHalfDays: 2 }],
      });
      await expect(assess(tx, vacation("2027-03-08", "2027-03-09"))).rejects.toMatchObject({
        code: "OVER_ALLOWANCE",
        overages: [{ year: 2027, halfDays: 2 }],
      });
    });

    it("does not charge a leave dated on or before the statement month", async () => {
      // Fully used according to the payslip, yet a leave inside the covered months adds nothing.
      const tx = fakeTx({
        allowanceHalfDays: 66,
        statements: [{ ...february, usedHalfDays: 66, availableHalfDays: 0 }],
      });
      await expect(assess(tx, vacation("2027-02-22", "2027-02-26"))).resolves.toEqual({
        warnings: [],
        overages: [],
      });
      // ...while the first day after the month is charged again.
      await expect(assess(tx, vacation("2027-03-01", "2027-03-01"))).rejects.toMatchObject({
        code: "OVER_ALLOWANCE",
      });
    });

    it("applies a statement of another year to that year only", async () => {
      const tx = fakeTx({
        allowanceHalfDays: 10,
        statements: [{ ...february, year: 2028, asOfMonth: "2028-02-01" }],
        booked: [["2027-02-01", "2027-02-03"]],
      });
      // 2027 has no statement: 6 booked + 10 requested half days against 10.
      await expect(assess(tx, vacation("2027-01-04", "2027-01-08"))).rejects.toMatchObject({
        code: "OVER_ALLOWANCE",
        overages: [{ year: 2027, halfDays: 6 }],
      });
    });
  });
});
