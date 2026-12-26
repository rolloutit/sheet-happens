import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryLeaveDb } from "@/src/server/leave/in-memory-leave-db";

import { buildSyntheticPayslipPdf } from "./synthetic-payslip-pdf";

const holder: { db: ReturnType<typeof createInMemoryLeaveDb> } = { db: undefined as never };

vi.mock("@/src/server/db/client", () => ({
  prisma: new Proxy({}, { get: (_target, key) => (holder.db.prisma as never)[key] }),
}));
vi.mock("@/src/server/attendance/schedules", () => ({
  listSchedulePeriods: vi.fn(async () => ({
    get: () => [{ preset: "FULL_40", validFrom: "2020-01-01", validTo: null }],
  })),
}));
vi.mock("@/src/server/leave/allowance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/leave/allowance")>()),
  loadYearHolidays: vi.fn(
    async (years: number[]) => new Map(years.map((y) => [y, { dates: [], known: true }])),
  ),
}));

const { reconcileLeaveFromPayslip, reconcileLeaveFromLatestPayslips } =
  await import("./leave-reconciliation");

const teszt = {
  id: "member-1",
  displayName: "Teszt Elek",
  firstName: "Elek",
  lastName: "Teszt",
  currentProfile: "EMPLOYEE" as const,
};
const minta = {
  id: "member-2",
  displayName: "Minta Mária",
  firstName: "Mária",
  lastName: "Minta",
  currentProfile: "EMPLOYEE" as const,
};
const november = new Date("2026-11-01T00:00:00.000Z");
const october = new Date("2026-10-01T00:00:00.000Z");

function storageFor(files: Record<string, Uint8Array>) {
  return {
    getObject: vi.fn(async ({ key }: { key: string }) => ({
      bucket: "bucket",
      key,
      body: Buffer.from(files[key] ?? new Uint8Array()),
      contentType: "application/pdf",
      byteSize: null,
    })),
  } as never;
}

describe("reconcileLeaveFromPayslip", () => {
  beforeEach(() => {
    holder.db = createInMemoryLeaveDb({
      members: [teszt, minta],
      payslips: [{ id: "p-1", employeeMemberId: "member-1", periodStart: november }],
    });
  });

  const run = (bytes: Uint8Array | undefined, payslipId = "p-1") =>
    reconcileLeaveFromPayslip({ payslipId, bytes, actorMemberId: "admin-1" });

  it("applies the figures of a readable payslip", async () => {
    const outcome = await run(buildSyntheticPayslipPdf({}));

    expect(outcome).toMatchObject({
      status: "updated",
      year: 2026,
      asOfMonth: "2026-11",
      after: { allowanceHalfDays: 66, usedHalfDays: 22, availableHalfDays: 44 },
    });
    expect(holder.db.state.statements).toHaveLength(1);
  });

  it("skips when the name on the PDF is someone else's", async () => {
    const outcome = await run(buildSyntheticPayslipPdf({ name: "Minta Mária" }));
    expect(outcome).toMatchObject({ status: "skipped", reason: "name_mismatch" });
    expect(holder.db.state.statements).toHaveLength(0);
    expect(holder.db.state.allowances).toHaveLength(0);
  });

  it("takes a name that fits in part only once an admin has confirmed the person", async () => {
    const reconcile = (name: string, personConfirmed: boolean) =>
      reconcileLeaveFromPayslip({
        ...{ payslipId: "p-1", bytes: buildSyntheticPayslipPdf({ name }) },
        ...{ actorMemberId: "admin-1", personConfirmed },
      });
    const mismatch = { status: "skipped", reason: "name_mismatch" };
    expect(await reconcile("Teszt Elek Imre", false)).toMatchObject(mismatch);
    // Confirmed or not, somebody else's figures are never taken.
    expect(await reconcile("Minta Mária", true)).toMatchObject(mismatch);
    expect(holder.db.state.statements).toHaveLength(0);
    expect(await reconcile("Teszt Elek Imre", true)).toMatchObject({ status: "updated" });
  });

  it("accepts the name in the other order", async () => {
    const outcome = await run(buildSyntheticPayslipPdf({ name: "Elek Teszt" }));
    expect(outcome).toMatchObject({ status: "updated" });
  });

  it("skips when the PDF is for another month than the payslip", async () => {
    const outcome = await run(buildSyntheticPayslipPdf({ header: "2026. október" }));
    expect(outcome).toMatchObject({ status: "skipped", reason: "month_mismatch" });
    expect(holder.db.state.statements).toHaveLength(0);
  });

  it.each([
    ["a file that is not a PDF", new TextEncoder().encode("not a pdf"), "unreadable"],
    [
      "a page without the leave block",
      buildSyntheticPayslipPdf({ omitLeaveBlock: true }),
      "leave_block_missing",
    ],
    [
      "numbers that do not add up",
      buildSyntheticPayslipPdf({ available: "21" }),
      "inconsistent_numbers",
    ],
  ])("skips %s", async (_label, bytes, reason) => {
    expect(await run(bytes)).toMatchObject({ status: "skipped", reason });
    expect(holder.db.state.statements).toHaveLength(0);
  });

  it("skips an unknown payslip", async () => {
    expect(await run(buildSyntheticPayslipPdf({}), "missing")).toEqual({
      status: "skipped",
      reason: "no_payslip",
    });
  });
});

describe("reconcileLeaveFromLatestPayslips", () => {
  beforeEach(() => {
    holder.db = createInMemoryLeaveDb({
      members: [
        teszt,
        minta,
        {
          ...teszt,
          id: "member-3",
          displayName: "Nincs Bérjegyzék",
          firstName: "Bérjegyzék",
          lastName: "Nincs",
        },
      ],
      payslips: [
        { id: "p-oct", employeeMemberId: "member-1", periodStart: october },
        { id: "p-nov", employeeMemberId: "member-1", periodStart: november },
        { id: "p-minta", employeeMemberId: "member-2", periodStart: november },
      ],
    });
  });

  const storage = () =>
    storageFor({
      "payslips/p-oct.pdf": buildSyntheticPayslipPdf({
        header: "2026. október",
        total: "33",
        used: "9",
        available: "24",
      }),
      "payslips/p-nov.pdf": buildSyntheticPayslipPdf({}),
      // Another person's name in this member's file.
      "payslips/p-minta.pdf": buildSyntheticPayslipPdf({ name: "Valaki Más" }),
    });

  it("reconciles each member's latest payslip and reports what it did", async () => {
    const results = await reconcileLeaveFromLatestPayslips(
      { actorMemberId: "admin-1" },
      { storage: storage() },
    );

    expect(results.map(({ memberName, outcome }) => [memberName, outcome.status])).toEqual([
      ["Teszt Elek", "updated"],
      ["Minta Mária", "skipped"],
      ["Nincs Bérjegyzék", "skipped"],
    ]);
    expect(results[0]!.outcome).toMatchObject({
      asOfMonth: "2026-11",
      after: { usedHalfDays: 22 },
    });
    expect(results[1]!.outcome).toMatchObject({ reason: "name_mismatch" });
    expect(results[2]!.outcome).toMatchObject({ reason: "no_payslip" });
    // Only the latest payslip was read.
    expect(holder.db.state.statements.map((row) => row.payslipId)).toEqual(["p-nov"]);
  });

  it("is idempotent: a second run matches everything and writes no audit", async () => {
    await reconcileLeaveFromLatestPayslips({ actorMemberId: "admin-1" }, { storage: storage() });
    const audits = holder.db.state.audits.length;

    const second = await reconcileLeaveFromLatestPayslips(
      { actorMemberId: "admin-1" },
      { storage: storage() },
    );

    expect(second[0]!.outcome).toMatchObject({ status: "matched" });
    expect(holder.db.state.audits).toHaveLength(audits);
  });
});
