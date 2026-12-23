import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  member: { findMany: vi.fn() },
  timeEntry: { groupBy: vi.fn() },
  timesheet: { groupBy: vi.fn() },
  payslip: { groupBy: vi.fn() },
  contractorInvoice: { findMany: vi.fn() },
  employmentSchedule: { groupBy: vi.fn() },
  leave: { groupBy: vi.fn() },
}));

vi.mock("@/src/server/db/client", () => ({ prisma: db }));

import { listMembersDueForAnonymization, retentionEnd } from "./anonymization-due";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const period = (profile: string, validFrom: string) => ({ profile, validFrom: day(validFrom) });

const member = (overrides: Record<string, unknown> = {}) => ({
  id: "m1",
  displayName: "Ann Kiss",
  email: "ann@example.com",
  currentProfile: "CONTRACTOR",
  deletedAt: new Date("2027-05-10T10:00:00.000Z"),
  profilePeriods: [period("CONTRACTOR", "2026-01-05")],
  ...overrides,
});
const employee = member({
  currentProfile: "EMPLOYEE",
  profilePeriods: [period("EMPLOYEE", "2026-01-05")],
});

const hours = (first: string, last = first) =>
  db.timeEntry.groupBy.mockResolvedValue([
    { memberId: "m1", _min: { localDate: day(first) }, _max: { localDate: day(last) } },
  ]);
const payslips = (first: string, last: string) =>
  db.payslip.groupBy.mockResolvedValue([
    { employeeMemberId: "m1", _min: { periodStart: day(first) }, _max: { periodEnd: day(last) } },
  ]);
const schedule = (validFrom: string, validTo: string | null) =>
  db.employmentSchedule.groupBy.mockResolvedValue([
    {
      memberId: "m1",
      _min: { validFrom: day(validFrom) },
      _max: { validTo: validTo ? day(validTo) : null },
      _count: { _all: 1, validTo: validTo ? 1 : 0 },
    },
  ]);
const leave = (startDate: string, endDate: string) =>
  db.leave.groupBy.mockResolvedValue([
    { memberId: "m1", _min: { startDate: day(startDate) }, _max: { endDate: day(endDate) } },
  ]);
const invoices = (...uploads: string[]) =>
  db.contractorInvoice.findMany.mockResolvedValue(
    uploads.map((upload) => ({
      createdAt: new Date(upload),
      timesheet: { contractorMemberId: "m1" },
    })),
  );

beforeEach(() => {
  vi.resetAllMocks();
  db.member.findMany.mockResolvedValue([member()]);
  for (const model of [db.timeEntry, db.timesheet, db.payslip, db.employmentSchedule, db.leave]) {
    model.groupBy.mockResolvedValue([]);
  }
  db.contractorInvoice.findMany.mockResolvedValue([]);
});

const due = (today: string) => listMembersDueForAnonymization({ today });

describe("retention period", () => {
  it("reports a snooze only while it runs", async () => {
    hours("2026-03-14");
    db.member.findMany.mockResolvedValue([
      member({
        inactivitySnoozedUntil: day("2035-06-01"),
        inactivitySnoozedBy: { displayName: "Admin" },
      }),
    ]);
    expect((await due("2035-05-31"))[0]).toMatchObject({
      snoozedUntil: "2035-06-01",
      snoozedByName: "Admin",
    });
    expect((await due("2035-06-01"))[0]).toMatchObject({
      snoozedUntil: null,
      snoozedByName: null,
    });
  });

  it("runs to the end of the eighth year after the last record", async () => {
    expect(retentionEnd("2026-01-01")).toBe("2034-12-31");
    expect(retentionEnd("2026-12-31")).toBe("2034-12-31");

    hours("2025-02-01", "2026-03-14");
    await expect(due("2034-12-31")).resolves.toEqual([]);
    await expect(due("2035-01-01")).resolves.toEqual([
      {
        id: "m1",
        name: "Ann Kiss",
        email: "ann@example.com",
        lastRecord: { date: "2026-03-14", kind: "hours" },
        archivedOn: "2027-05-10",
        retentionEndsOn: "2034-12-31",
        snoozedUntil: null,
        snoozedByName: null,
      },
    ]);
  });

  it("counts from the latest of hours, timesheet, payslip and invoice", async () => {
    const last = async () => (await due("2050-01-01"))[0]?.lastRecord;

    hours("2026-03-14");
    db.timesheet.groupBy.mockResolvedValue([
      { contractorMemberId: "m1", _max: { periodEnd: day("2026-03-31") } },
    ]);
    expect(await last()).toEqual({ date: "2026-03-31", kind: "timesheet" });
    payslips("2026-01-01", "2026-04-30");
    expect(await last()).toEqual({ date: "2026-04-30", kind: "payslip" });
    invoices("2026-05-02T08:00:00.000Z", "2026-04-02T08:00:00.000Z");
    expect(await last()).toEqual({ date: "2026-05-02", kind: "invoice" });
    hours("2026-03-14", "2026-06-01");
    expect(await last()).toEqual({ date: "2026-06-01", kind: "hours" });
  });

  it("counts leave after the last hours, up to its last day", async () => {
    db.member.findMany.mockResolvedValue([employee]);
    hours("2026-01-20");
    leave("2026-02-01", "2028-02-10");
    await expect(due("2036-12-31")).resolves.toEqual([]);
    expect((await due("2037-01-01"))[0]?.lastRecord).toEqual({ date: "2028-02-10", kind: "leave" });
  });

  it("counts the work schedule to its end, or to the archiving if it is still open", async () => {
    db.member.findMany.mockResolvedValue([employee]);
    hours("2026-01-20");
    schedule("2026-01-05", "2026-06-30");
    expect((await due("2050-01-01"))[0]?.lastRecord).toEqual({
      date: "2026-06-30",
      kind: "employment",
    });
    schedule("2026-01-05", null);
    await expect(due("2035-12-31")).resolves.toEqual([]);
    expect((await due("2036-01-01"))[0]?.lastRecord).toEqual({
      date: "2027-05-10",
      kind: "employment",
    });
  });

  it("takes the year of an upload in Hungarian time", async () => {
    hours("2026-12-01");
    invoices("2026-12-31T23:30:00.000Z");
    await expect(due("2035-12-31")).resolves.toEqual([]);
    expect((await due("2036-01-01"))[0]?.retentionEndsOn).toBe("2035-12-31");
  });

  it("counts from the year of archiving without any record", async () => {
    await expect(due("2035-12-31")).resolves.toEqual([]);
    expect((await due("2036-01-01"))[0]).toMatchObject({
      lastRecord: null,
      archivedOn: "2027-05-10",
      retentionEndsOn: "2035-12-31",
    });
  });

  it("asks only for archived members who are not anonymized yet", async () => {
    await due("2050-01-01");
    expect(db.member.findMany.mock.calls[0]?.[0].where).toEqual({
      deletedAt: { not: null },
      anonymizedAt: null,
    });
  });
});

describe("employment before 2025", () => {
  const offered = async () => (await due("2050-01-01")).length === 1;

  it("offers an employee whose employment started in 2025 or later", async () => {
    db.member.findMany.mockResolvedValue([
      { ...employee, profilePeriods: [period("EMPLOYEE", "2025-01-01")] },
    ]);
    hours("2025-01-01", "2026-03-14");
    payslips("2025-01-01", "2026-03-31");
    schedule("2025-01-01", "2026-03-31");
    expect(await offered()).toBe(true);
  });

  it("never offers someone with an earlier employee profile, even as a contractor since", async () => {
    db.member.findMany.mockResolvedValue([
      member({
        profilePeriods: [period("EMPLOYEE", "2024-12-31"), period("CONTRACTOR", "2025-06-01")],
      }),
    ]);
    expect(await offered()).toBe(false);
  });

  it("never offers someone with an earlier work schedule or payslip", async () => {
    db.member.findMany.mockResolvedValue([employee]);
    expect(await offered()).toBe(true);
    schedule("2019-03-01", "2026-03-31");
    expect(await offered()).toBe(false);
    db.employmentSchedule.groupBy.mockResolvedValue([]);
    payslips("2024-12-01", "2026-03-31");
    expect(await offered()).toBe(false);
  });

  it("never offers an employee with earlier hours or leave", async () => {
    db.member.findMany.mockResolvedValue([employee]);
    hours("2024-12-31", "2026-03-14");
    expect(await offered()).toBe(false);
    hours("2026-03-14");
    leave("2024-08-01", "2024-08-05");
    expect(await offered()).toBe(false);
  });

  it("offers a contractor with earlier records, even if employed from 2025 on", async () => {
    hours("2022-02-01", "2026-03-14");
    invoices("2022-03-02T08:00:00.000Z");
    expect(await offered()).toBe(true);

    db.member.findMany.mockResolvedValue([
      member({
        currentProfile: "EMPLOYEE",
        profilePeriods: [period("CONTRACTOR", "2022-01-01"), period("EMPLOYEE", "2025-06-01")],
      }),
    ]);
    expect(await offered()).toBe(true);
  });
});
