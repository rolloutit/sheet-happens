import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/src/server/db/client", () => ({ prisma: {} }));

const { assessLeaveAllowance } = await import("./allowance");

const fullTime = [{ preset: "FULL_40" as const, validFrom: "2020-01-01", validTo: null }];
const known2027 = new Map([[2027, { dates: ["2027-01-01"], known: true }]]);

function vacation(startDate: string, endDate: string) {
  return { type: "VACATION" as const, startDate, endDate, dayPart: "FULL" as const };
}

function fakeTx(input: { allowanceHalfDays: number | null; booked?: Array<[string, string]> }) {
  return {
    leaveAllowance: {
      findMany: vi.fn(async () =>
        input.allowanceHalfDays === null ? [] : [{ year: 2027, halfDays: input.allowanceHalfDays }],
      ),
    },
    leave: {
      findMany: vi.fn(async () =>
        (input.booked ?? []).map(([start, end]) => ({
          startDate: new Date(`${start}T00:00:00.000Z`),
          endDate: new Date(`${end}T00:00:00.000Z`),
          dayPart: "FULL",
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
  } = {},
) {
  return assessLeaveAllowance(tx as never, {
    memberId: "member-1",
    leave,
    schedule: fullTime,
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
});
