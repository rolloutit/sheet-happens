import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryLeaveDb } from "./in-memory-leave-db";

vi.mock("@/src/server/db/client", () => ({ prisma: {} }));
vi.mock("@/src/server/attendance/schedules", () => ({
  listSchedulePeriods: vi.fn(
    async () =>
      new Map([["member-1", [{ preset: "FULL_40", validFrom: "2020-01-01", validTo: null }]]]),
  ),
}));

const { applyLeaveBalanceStatement, restoreAfterStatementRemoved, payslipAllowanceNote } =
  await import("./payslip-balance");

const member = {
  id: "member-1",
  displayName: "Teszt Elek",
  firstName: "Elek",
  lastName: "Teszt",
  currentProfile: "EMPLOYEE" as const,
};
const now = new Date("2026-12-22T10:00:00.000Z");

/** The statement of one payslip month; 33 days in total, 11 used, 22 available by default. */
function statement(
  asOfMonth: string,
  payslipId: string,
  figures: { total?: number; used?: number } = {},
) {
  const total = (figures.total ?? 33) * 2;
  const used = (figures.used ?? 11) * 2;
  return {
    memberId: "member-1",
    payslipId,
    year: Number(asOfMonth.slice(0, 4)),
    asOfMonth,
    totalHalfDays: total,
    usedHalfDays: used,
    availableHalfDays: total - used,
  };
}

function apply(db: ReturnType<typeof createInMemoryLeaveDb>, input: ReturnType<typeof statement>) {
  return applyLeaveBalanceStatement(db.tx as never, {
    ...input,
    holidays: { dates: [] },
    actorMemberId: "admin-1",
    now,
  });
}

describe("applyLeaveBalanceStatement", () => {
  let db: ReturnType<typeof createInMemoryLeaveDb>;
  beforeEach(() => {
    db = createInMemoryLeaveDb({ members: [member] });
  });

  it("sets the allowance and used days from the payslip when nothing was set", async () => {
    const outcome = await apply(db, statement("2026-11-01", "p-nov"));

    expect(outcome).toEqual({
      status: "updated",
      year: 2026,
      asOfMonth: "2026-11",
      before: { allowanceHalfDays: null, usedHalfDays: 0, availableHalfDays: null },
      after: { allowanceHalfDays: 66, usedHalfDays: 22, availableHalfDays: 44 },
      allowance: "set",
    });
    expect(db.state.allowances).toEqual([
      expect.objectContaining({
        memberId: "member-1",
        year: 2026,
        halfDays: 66,
        note: "Bérjegyzék alapján (2026. november)",
      }),
    ]);
    expect(db.state.statements).toHaveLength(1);
    expect(db.state.audits).toEqual([
      expect.objectContaining({
        action: "leave_balance.reconciled",
        targetId: "member-1",
        after: expect.objectContaining({ payslipId: "p-nov", usedHalfDays: 22 }),
      }),
    ]);
  });

  it("counts leave recorded after the statement month and ignores what came before", async () => {
    db = createInMemoryLeaveDb({
      members: [member],
      leaves: [
        // Before the month's end: the payslip already includes it, recorded or not.
        { memberId: "member-1", startDate: "2026-10-05", endDate: "2026-10-09", dayPart: "FULL" },
        { memberId: "member-1", startDate: "2026-11-30", endDate: "2026-11-30", dayPart: "FULL" },
        // After: Monday 7 to Tuesday 8 December, and a morning on the 14th.
        { memberId: "member-1", startDate: "2026-12-07", endDate: "2026-12-08", dayPart: "FULL" },
        {
          memberId: "member-1",
          startDate: "2026-12-14",
          endDate: "2026-12-14",
          dayPart: "MORNING",
        },
      ],
    });

    const outcome = await apply(db, statement("2026-11-01", "p-nov"));

    // 22 half days from the payslip + 4 + 1 recorded after November.
    expect(outcome).toMatchObject({
      status: "updated",
      after: { allowanceHalfDays: 66, usedHalfDays: 27, availableHalfDays: 39 },
    });
  });

  it("reports matched, without changing the numbers, when the app already agrees", async () => {
    db = createInMemoryLeaveDb({
      members: [member],
      allowances: [{ memberId: "member-1", year: 2026, halfDays: 66, note: "Hand-set" }],
      leaves: [
        // 11 workdays recorded before the end of November: the payslip says 11 used.
        { memberId: "member-1", startDate: "2026-08-03", endDate: "2026-08-14", dayPart: "FULL" },
      ],
    });
    // Monday 3 to Friday 14 August is ten workdays; one more recorded day makes eleven.
    db.state.leaves.push({
      memberId: "member-1",
      startDate: "2026-09-01",
      endDate: "2026-09-01",
      dayPart: "FULL",
    });

    const outcome = await apply(db, statement("2026-11-01", "p-nov"));

    expect(outcome).toEqual({
      status: "matched",
      year: 2026,
      asOfMonth: "2026-11",
      numbers: { allowanceHalfDays: 66, usedHalfDays: 22, availableHalfDays: 44 },
    });
    // The allowance the admin typed stays as it was.
    expect(db.state.allowances[0]).toMatchObject({ halfDays: 66, note: "Hand-set" });
    expect(db.tx.leaveAllowance.upsert).not.toHaveBeenCalled();
  });

  it("changes a differing allowance and says so", async () => {
    db = createInMemoryLeaveDb({
      members: [member],
      allowances: [{ memberId: "member-1", year: 2026, halfDays: 50, note: null }],
    });

    const outcome = await apply(db, statement("2026-11-01", "p-nov"));

    expect(outcome).toMatchObject({
      status: "updated",
      allowance: "changed",
      before: { allowanceHalfDays: 50 },
      after: { allowanceHalfDays: 66 },
    });
    expect(db.state.allowances[0]).toMatchObject({ halfDays: 66 });
  });

  it("is idempotent: applying the same statement again matches and writes no audit", async () => {
    await apply(db, statement("2026-11-01", "p-nov"));
    const audits = db.state.audits.length;
    const upserts = db.tx.leaveAllowance.upsert.mock.calls.length;

    const second = await apply(db, statement("2026-11-01", "p-nov"));

    expect(second).toMatchObject({ status: "matched", year: 2026 });
    expect(db.state.audits).toHaveLength(audits);
    expect(db.tx.leaveAllowance.upsert.mock.calls).toHaveLength(upserts);
    expect(db.state.statements).toHaveLength(1);
  });

  it("lets the latest month win and stores an older one without applying it", async () => {
    await apply(db, statement("2026-11-01", "p-nov", { total: 33, used: 11 }));

    const older = await apply(db, statement("2026-10-01", "p-oct", { total: 30, used: 9 }));

    expect(older).toEqual({
      status: "skipped",
      reason: "older_than_applied",
      year: 2026,
      asOfMonth: "2026-10",
    });
    expect(db.state.statements.map((row) => row.payslipId).sort()).toEqual(["p-nov", "p-oct"]);
    expect(db.state.allowances[0]).toMatchObject({ halfDays: 66 });

    const newer = await apply(db, statement("2026-12-01", "p-dec", { total: 33, used: 14 }));
    expect(newer).toMatchObject({
      status: "updated",
      before: { usedHalfDays: 22 },
      after: { usedHalfDays: 28 },
    });
  });

  it("replaces the statement when the same payslip is read again with other numbers", async () => {
    await apply(db, statement("2026-11-01", "p-nov", { used: 11 }));

    const corrected = await apply(db, statement("2026-11-01", "p-nov", { used: 12 }));

    expect(corrected).toMatchObject({ status: "updated", after: { usedHalfDays: 24 } });
    expect(db.state.statements).toHaveLength(1);
    expect(db.state.statements[0]).toMatchObject({ usedHalfDays: 24 });
  });

  it("skips someone who is not an employee, and an implausible total", async () => {
    db = createInMemoryLeaveDb({ members: [{ ...member, currentProfile: "CONTRACTOR" }] });
    await expect(apply(db, statement("2026-11-01", "p-nov"))).resolves.toMatchObject({
      status: "skipped",
      reason: "not_employee",
    });

    db = createInMemoryLeaveDb({ members: [member] });
    await expect(
      apply(db, statement("2026-11-01", "p-nov", { total: 150, used: 0 })),
    ).resolves.toMatchObject({ status: "skipped", reason: "invalid_number" });
    expect(db.state.statements).toHaveLength(0);
    expect(db.state.allowances).toHaveLength(0);
  });
});

describe("restoreAfterStatementRemoved", () => {
  let db: ReturnType<typeof createInMemoryLeaveDb>;
  beforeEach(async () => {
    db = createInMemoryLeaveDb({ members: [member] });
    await apply(db, statement("2026-10-01", "p-oct", { total: 30, used: 9 }));
    await apply(db, statement("2026-11-01", "p-nov", { total: 33, used: 11 }));
    // October is older than November's applied statement: it was stored, the allowance is November's.
    expect(db.state.allowances[0]).toMatchObject({ halfDays: 66 });
  });

  it("applies the previous statement again when the latest payslip is deleted", async () => {
    db.removePayslip("p-nov");
    await restoreAfterStatementRemoved(db.tx as never, {
      memberId: "member-1",
      year: 2026,
      removedAsOfMonth: "2026-11-01",
      actorMemberId: "admin-1",
      now,
    });

    expect(db.state.allowances[0]).toMatchObject({
      halfDays: 60,
      note: payslipAllowanceNote("2026-10-01"),
    });
    expect(db.state.audits.at(-1)).toMatchObject({
      action: "leave_balance.reconciled",
      after: expect.objectContaining({ reason: "payslip_removed", payslipId: "p-oct" }),
    });
  });

  it("keeps the number but drops the payslip note when no statement is left", async () => {
    db.removePayslip("p-nov");
    db.removePayslip("p-oct");
    await restoreAfterStatementRemoved(db.tx as never, {
      memberId: "member-1",
      year: 2026,
      removedAsOfMonth: "2026-11-01",
      actorMemberId: "admin-1",
      now,
    });

    expect(db.state.allowances[0]).toMatchObject({ halfDays: 66, note: null });
  });

  it("leaves a hand-written note alone", async () => {
    db.state.allowances[0]!.note = "Agreed in the contract";
    db.removePayslip("p-nov");
    db.removePayslip("p-oct");
    await restoreAfterStatementRemoved(db.tx as never, {
      memberId: "member-1",
      year: 2026,
      removedAsOfMonth: "2026-11-01",
      actorMemberId: "admin-1",
      now,
    });

    expect(db.state.allowances[0]).toMatchObject({ note: "Agreed in the contract" });
  });

  it("leaves a hand-edited allowance alone when an older, never-applied payslip is deleted", async () => {
    db.state.allowances[0]!.halfDays = 70;
    db.state.allowances[0]!.note = "Agreed in the contract";
    const auditsBefore = db.state.audits.length;
    db.removePayslip("p-oct");
    await restoreAfterStatementRemoved(db.tx as never, {
      memberId: "member-1",
      year: 2026,
      removedAsOfMonth: "2026-10-01",
      actorMemberId: "admin-1",
      now,
    });

    expect(db.state.allowances[0]).toMatchObject({
      halfDays: 70,
      note: "Agreed in the contract",
    });
    expect(db.state.audits).toHaveLength(auditsBefore);
  });
});
