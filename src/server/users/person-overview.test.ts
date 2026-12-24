import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  getPersonForAdmin: vi.fn(),
  findAssignments: vi.fn(),
  findInvoices: vi.fn(),
  findEntry: vi.fn(),
  findDeclaration: vi.fn(),
  getMonth: vi.fn(),
  listMemberRates: vi.fn(),
  listAssignmentRates: vi.fn(),
  listPayslips: vi.fn(),
  listTimesheets: vi.fn(),
  listLeave: vi.fn(),
  getAllowances: vi.fn(),
  getSchedule: vi.fn(),
  listOrders: vi.fn(),
  listAmendments: vi.fn(),
  getWeek: vi.fn(),
}));

vi.mock("@/src/server/auth/app-access", () => ({
  requireAdminAppMemberForAction: mocks.requireAdmin,
}));
// Reads only, and only these: any other access to the database fails the test.
vi.mock("@/src/server/db/client", () => ({
  prisma: {
    projectAssignment: { findMany: mocks.findAssignments },
    contractorInvoice: { findMany: mocks.findInvoices },
    timeEntry: { findFirst: mocks.findEntry },
    monthlyHourDeclaration: { findFirst: mocks.findDeclaration },
  },
}));
vi.mock("./people", () => ({ getPersonForAdmin: mocks.getPersonForAdmin }));
vi.mock("@/src/server/time-tracking", () => ({ getMemberMonthOverview: mocks.getMonth }));
vi.mock("@/src/server/rates", () => ({
  listMemberRatesForAdmin: mocks.listMemberRates,
  listAssignmentRatesForAdmin: mocks.listAssignmentRates,
}));
vi.mock("@/src/server/payslips", () => ({ listPayslipsForAdmin: mocks.listPayslips }));
vi.mock("@/src/server/timesheets", () => ({ listTimesheetsForAdmin: mocks.listTimesheets }));
vi.mock("@/src/server/leave", () => ({
  ALLOWANCE_FIRST_YEAR: 2027,
  getAllowanceSummaries: mocks.getAllowances,
  listLeaveForAdmin: mocks.listLeave,
}));
vi.mock("@/src/server/attendance/schedules", () => ({ getSchedulePeriods: mocks.getSchedule }));
vi.mock("@/src/server/contracts", () => ({
  listAmendmentStatusForAdmin: mocks.listAmendments,
  listOrderStatusForAdmin: mocks.listOrders,
}));
vi.mock("@/src/server/notifications/week-status", () => ({
  getLastClosedWeekMissing: mocks.getWeek,
}));

import { getPersonOverviewForAdmin } from "./person-overview";

const ID = "11111111-1111-4111-8111-111111111111";
const today = "2027-03-10";
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const person = (overrides: object = {}) => ({
  id: ID,
  name: "Lena Varga",
  email: "lena@example.com",
  profileValue: "EMPLOYEE",
  roleValue: "MEMBER",
  state: "active",
  anonymized: false,
  ...overrides,
});
const assignment = (id: string, overrides: object = {}, project: object = {}) => ({
  id,
  active: true,
  validFrom: day("2026-01-01"),
  validTo: null,
  project: {
    id: `p-${id}`,
    name: id,
    colorToken: "teal",
    status: "ACTIVE",
    isInternal: false,
    ...project,
  },
  ...overrides,
});
const rate = (validFrom: string, validTo: string | null, hourlyRate: string) => ({
  id: validFrom,
  validFrom,
  validTo,
  hourlyRate,
  currencyCode: "EUR",
  createdAt: "",
  createdByName: "Admin",
  note: "a private note",
});
const leave = (id: string, startDate: string, endDate: string, overrides: object = {}) => ({
  id,
  kind: "vacation",
  dayPart: "FULL",
  startDate,
  endDate,
  workdays: 1,
  note: "a private note",
  attachment: null,
  ...overrides,
});
const timesheet = (id: string, periodStart: string, status: string) => ({
  id,
  periodStart,
  status,
  totalMinutes: 6000,
  totalAmount: "3000.00",
  currencyCode: "EUR",
});

const amendment = (effectiveFrom: string | null, state: string, overrides: object = {}) => ({
  ...{ effectiveFrom, state, ended: false, amountDiffers: false, previousDiffers: false },
  salary: { amount: "987654", currencyCode: "HUF" },
  ...overrides,
});

function givenTimesheets(rows: ReturnType<typeof timesheet>[]) {
  mocks.listTimesheets.mockImplementation(async ({ status }: { status?: string[] }) => {
    const matching = status ? rows.filter((row) => status.includes(row.status)) : rows.slice(0, 6);
    return { rows: matching, totalItems: rows.length };
  });
}

const load = async () => (await getPersonOverviewForAdmin(ID, { today }))!;
const kinds = async () => (await load()).attention.map(({ kind }) => kind);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireAdmin.mockResolvedValue({});
  mocks.getPersonForAdmin.mockResolvedValue(person());
  mocks.findAssignments.mockResolvedValue([]);
  mocks.findInvoices.mockResolvedValue([]);
  mocks.getMonth.mockImplementation(async ({ monthStart }: { monthStart: Date }) => ({
    monthStart: monthStart.toISOString().slice(0, 10),
    trackedMinutes: 0,
    declaredMinutes: 0,
    tracked: [],
    declared: [],
  }));
  mocks.listMemberRates.mockResolvedValue([{ ratePeriods: [rate("2026-01-01", null, "20")] }]);
  mocks.listAssignmentRates.mockResolvedValue([]);
  mocks.listPayslips.mockResolvedValue({
    rows: [{ id: "ps-1", periodStart: day("2027-02-01") }],
    totalItems: 1,
  });
  givenTimesheets([]);
  mocks.listLeave.mockResolvedValue({ rows: [], pendingCount: 0 });
  mocks.getAllowances.mockResolvedValue([{ year: 2027, allowanceHalfDays: 40 }]);
  mocks.getSchedule.mockResolvedValue([
    { id: "s", preset: "FULL_40", validFrom: "2026-01-01", validTo: null, needsReview: false },
  ]);
  mocks.listOrders.mockResolvedValue([]);
  mocks.listAmendments.mockResolvedValue([]);
  mocks.getWeek.mockResolvedValue(null);
});

describe("who can see a person", () => {
  const nothingWasRead = () => {
    for (const [name, mock] of Object.entries(mocks)) {
      if (name !== "requireAdmin" && name !== "getPersonForAdmin") {
        expect(mock, name).not.toHaveBeenCalled();
      }
    }
  };

  it("refuses everybody but an admin, before looking the id up", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Admin access required."));
    await expect(getPersonOverviewForAdmin(ID, { today })).rejects.toThrow("Admin access");
    expect(mocks.getPersonForAdmin).not.toHaveBeenCalled();
    nothingWasRead();
  });

  it.each(["", "nonsense", "../people", `${ID}x`, "%00"])(
    "finds nobody by %j, without asking the database",
    async (id) => {
      expect(await getPersonOverviewForAdmin(id, { today })).toBeNull();
      expect(mocks.getPersonForAdmin).not.toHaveBeenCalled();
      nothingWasRead();
    },
  );

  it.each([
    ["unknown", null],
    ["anonymized", person({ anonymized: true, state: "locked", name: "Volt munkatárs #3" })],
  ])("finds nobody when the member is %s", async (_, found) => {
    mocks.getPersonForAdmin.mockResolvedValue(found);
    expect(await getPersonOverviewForAdmin(ID, { today })).toBeNull();
    nothingWasRead();
  });
});

describe("what is shown", () => {
  it("asks every list about this member only", async () => {
    mocks.getPersonForAdmin.mockResolvedValue(person({ profileValue: "CONTRACTOR" }));
    await load();
    expect(mocks.listMemberRates).toHaveBeenCalledWith({ memberId: ID });
    expect(mocks.listAssignmentRates).toHaveBeenCalledWith({ memberId: ID });
    expect(mocks.listOrders).toHaveBeenCalledWith(today, { memberId: ID });
    expect(mocks.listPayslips.mock.lastCall![0]).toMatchObject({ employeeMemberId: ID });
    for (const [filters] of mocks.listTimesheets.mock.calls) {
      expect(filters).toMatchObject({ contractor: ID, includePaid: "1" });
    }
    expect(mocks.getMonth.mock.calls.map(([input]) => input)).toEqual([
      { memberId: ID, monthStart: day("2027-03-01") },
      { memberId: ID, monthStart: day("2027-02-01") },
    ]);
  });

  it("shows paperwork by profile, and what is left of the former one", async () => {
    expect(await load()).toMatchObject({ timesheets: null, payslips: { total: 1 } });
    expect((await load()).leave).not.toBeNull();

    givenTimesheets([timesheet("ts-1", "2026-05-01", "PAID")]);
    expect((await load()).timesheets).toMatchObject({ total: 1 });

    mocks.getPersonForAdmin.mockResolvedValue(person({ profileValue: "CONTRACTOR" }));
    mocks.listPayslips.mockResolvedValue({ rows: [], totalItems: 0 });
    givenTimesheets([]);
    expect(await load()).toMatchObject({ payslips: null, leave: null, timesheets: { rows: [] } });
    expect(mocks.listLeave).toHaveBeenCalledTimes(3);
  });

  it("puts what has ended last, and says what is still to come", async () => {
    mocks.findAssignments.mockResolvedValue([
      assignment("Archived", {}, { status: "ARCHIVED" }),
      assignment("Left", { active: false }),
      assignment("Last day today", { validTo: day(today) }),
      assignment("Over", { validTo: day("2027-03-09") }),
      assignment("Next", { validFrom: day("2027-04-01") }),
      assignment("Atlas", {}, { colorToken: "no such color" }),
    ]);
    const { projects } = await load();
    expect(projects.map(({ name, state }) => [name, state])).toEqual([
      ["Atlas", "current"],
      ["Last day today", "current"],
      ["Next", "upcoming"],
      ["Archived", "ended"],
      ["Left", "ended"],
      ["Over", "ended"],
    ]);
    expect(projects[0]!.colorToken).toBe("teal");
  });

  it("gives today's rate and the next one, and no note", async () => {
    mocks.getPersonForAdmin.mockResolvedValue(person({ profileValue: "CONTRACTOR" }));
    mocks.findAssignments.mockResolvedValue([
      assignment("Atlas"),
      assignment("Old", { active: false }),
    ]);
    mocks.listMemberRates.mockResolvedValue([
      {
        ratePeriods: [
          rate("2027-06-01", null, "30"),
          rate("2027-04-01", "2027-06-01", "25"),
          rate(today, "2027-04-01", "20"),
          // `validTo` is exclusive.
          rate("2026-01-01", today, "15"),
        ],
      },
    ]);
    mocks.listAssignmentRates.mockResolvedValue(
      ["Atlas", "Old"].map((id) => ({
        assignmentId: id,
        projectName: id,
        overrideRatePeriods: [rate("2026-01-01", null, "50")],
      })),
    );
    const { pay } = await load();
    expect(pay.current?.hourlyRate).toBe("20");
    expect(pay.next?.hourlyRate).toBe("25");
    expect(pay.projects.map(({ name, current }) => [name, current?.hourlyRate])).toEqual([
      ["Atlas", "50"],
    ]);
    expect(JSON.stringify(pay)).not.toContain("private note");
  });

  it("shows a timesheet as it was stored, with its newest invoice", async () => {
    givenTimesheets([timesheet("ts-1", "2027-02-01", "PAID")]);
    mocks.findInvoices.mockResolvedValue([
      { timesheetId: "ts-1", invoiceNumber: "B-2", status: "ACCEPTED" },
      { timesheetId: "ts-1", invoiceNumber: "B-1", status: "REJECTED" },
    ]);
    expect((await load()).timesheets!.rows).toEqual([
      {
        ...timesheet("ts-1", "2027-02-01", "PAID"),
        invoice: { number: "B-2", status: "ACCEPTED" },
      },
    ]);
  });

  it("splits leave by today, with its note", async () => {
    mocks.listLeave.mockResolvedValue({
      pendingCount: 0,
      rows: [
        leave("later", "2027-05-01", "2027-05-02"),
        leave("running", "2027-03-09", today),
        ...[8, 7, 6, 5, 4, 3].map((n) => leave(`past-${n}`, `2027-03-0${n}`, `2027-03-0${n}`)),
      ],
    });
    const { leave: found } = await load();
    expect(found!.upcoming.map(({ id }) => id)).toEqual(["running", "later"]);
    expect(found!.past.map(({ id }) => id)).toEqual([8, 7, 6, 5, 4].map((n) => `past-${n}`));
    expect(found!.past[0]!.note).toBe("a private note");
  });
});

describe("an archived member", () => {
  beforeEach(() => {
    mocks.getPersonForAdmin.mockResolvedValue(person({ state: "locked" }));
  });

  it("is asked for by name, with their leave", async () => {
    mocks.listLeave.mockResolvedValue({
      pendingCount: 0,
      rows: [leave("old", "2026-05-01", "2026-05-02")],
    });
    expect((await load()).leave!.past.map(({ id }) => id)).toEqual(["old"]);
    expect(mocks.getPersonForAdmin).toHaveBeenCalledWith(ID, { includeArchived: true });
    expect(mocks.listLeave.mock.lastCall![1]).toMatchObject({ includeArchived: true });
  });

  it("shows the last months with hours, not the empty current ones", async () => {
    const months = async () => (await load()).months.map(({ month }) => month);
    expect(await months()).toEqual(["2027-03-01", "2027-02-01"]);

    mocks.findEntry.mockResolvedValue({ localDate: day("2026-05-20") });
    expect(await months()).toEqual(["2026-05-01", "2026-04-01"]);

    mocks.findDeclaration.mockResolvedValue({ periodStart: day("2026-06-01") });
    expect(await months()).toEqual(["2026-06-01", "2026-05-01"]);
  });

  it("has no current project or schedule, but keeps the last rates", async () => {
    mocks.findAssignments.mockResolvedValue([
      assignment("Atlas"),
      assignment("Old", { active: false }),
    ]);
    mocks.getPersonForAdmin.mockResolvedValue(
      person({ state: "locked", profileValue: "CONTRACTOR" }),
    );
    mocks.listAssignmentRates.mockResolvedValue(
      ["Atlas", "Old"].map((id) => ({
        assignmentId: id,
        projectName: id,
        overrideRatePeriods: [rate("2026-01-01", null, "50")],
      })),
    );
    const { projects, schedule, pay } = await load();
    expect(projects.map(({ state }) => state)).toEqual(["ended", "ended"]);
    expect(schedule).toBeNull();
    expect(pay.current?.hourlyRate).toBe("20");
    expect(pay.projects.map(({ name }) => name)).toEqual(["Atlas"]);
  });

  it("is asked for nothing but to close an open timesheet", async () => {
    mocks.listMemberRates.mockResolvedValue([{ ratePeriods: [] }]);
    mocks.listAmendments.mockResolvedValue([amendment("2027-01-01", "missing")]);
    mocks.listPayslips.mockResolvedValue({ rows: [], totalItems: 0 });
    mocks.listLeave.mockResolvedValue({
      pendingCount: 1,
      rows: [leave("sick", "2027-02-01", "2027-02-01", { kind: "sick" })],
    });
    expect(await kinds()).toEqual([]);

    givenTimesheets([timesheet("a", "2027-01-01", "ACCEPTED")]);
    expect(await kinds()).toEqual(["timesheet"]);
    expect(mocks.getWeek).not.toHaveBeenCalled();
  });

  it("shows a vacation balance only if one was set", async () => {
    expect((await load()).leave!.allowance).not.toBeNull();
    mocks.getAllowances.mockResolvedValue([{ year: 2027, allowanceHalfDays: null }]);
    expect((await load()).leave!.allowance).toBeNull();
  });
});

describe("what needs attention", () => {
  it("is nothing for somebody whose papers are in order", async () => {
    expect(await kinds()).toEqual([]);
  });

  it("asks an employee for the usual things", async () => {
    mocks.listPayslips.mockResolvedValue({ rows: [], totalItems: 0 });
    mocks.listMemberRates.mockResolvedValue([{ ratePeriods: [] }]);
    mocks.getAllowances.mockResolvedValue([{ year: 2027, allowanceHalfDays: null }]);
    mocks.getSchedule.mockResolvedValue([
      { id: "s", preset: "FULL_40", validFrom: "2026-01-01", validTo: null, needsReview: true },
    ]);
    const sick = { kind: "sick" };
    mocks.listLeave.mockResolvedValue({
      pendingCount: 2,
      rows: [
        leave("today", today, today, sick),
        leave("missing", "2027-02-01", "2027-02-01", sick),
        leave("has one", "2027-02-02", "2027-02-02", { ...sick, attachment: { filename: "a" } }),
        leave("too old", "2027-01-31", "2027-01-31", sick),
      ],
    });
    mocks.getWeek.mockResolvedValue({
      weekStart: "2027-03-01",
      weekEnd: "2027-03-07",
      rows: [
        { memberId: "somebody else", projectNames: ["Secret"] },
        { memberId: ID, projectNames: ["Atlas"] },
      ],
    });

    expect((await load()).attention).toEqual([
      { kind: "payslip-missing", month: "2027-02-01" },
      {
        kind: "week-missing",
        weekStart: "2027-03-01",
        weekEnd: "2027-03-07",
        projectNames: ["Atlas"],
      },
      { kind: "sick-note-missing", count: 1 },
      { kind: "leave-pending", count: 2 },
      { kind: "schedule-review" },
      { kind: "allowance-unset", year: 2027 },
      { kind: "rate-missing" },
    ]);
  });

  it("expects no payslip for a month before the employment", async () => {
    mocks.listPayslips.mockResolvedValue({ rows: [], totalItems: 0 });
    mocks.getSchedule.mockResolvedValue([
      { id: "s", preset: "FULL_40", validFrom: "2027-03-01", validTo: null, needsReview: false },
    ]);
    expect(await kinds()).toEqual([]);
  });

  it("names the admin's next step for a contractor's timesheets, each once", async () => {
    mocks.getPersonForAdmin.mockResolvedValue(person({ profileValue: "CONTRACTOR" }));
    givenTimesheets([
      timesheet("a", "2027-02-01", "SUBMITTED"),
      timesheet("b", "2027-01-01", "INVOICED"),
      timesheet("c", "2026-12-01", "ACCEPTED"),
      // These wait for the contractor, or for nobody.
      timesheet("d", "2026-11-01", "APPROVED"),
      timesheet("e", "2026-10-01", "REJECTED"),
      timesheet("f", "2026-09-01", "PAID"),
      // Older than the rows on the page.
      timesheet("g", "2026-08-01", "ACCEPTED"),
    ]);
    const { attention, timesheets } = await load();
    expect(timesheets!.rows).toHaveLength(6);
    expect(
      attention.map((item) => (item.kind === "timesheet" ? [item.timesheetId, item.step] : item)),
    ).toEqual([
      ["a", "approve"],
      ["b", "invoice"],
      ["c", "pay"],
      ["g", "pay"],
    ]);
  });

  it("misses a timesheet only for a month with hours", async () => {
    mocks.getPersonForAdmin.mockResolvedValue(person({ profileValue: "CONTRACTOR" }));
    expect(await kinds()).toEqual([]);

    mocks.getMonth.mockResolvedValue({
      ...{ monthStart: "2027-02-01", trackedMinutes: 60, declaredMinutes: 0 },
      ...{ tracked: [], declared: [] },
    });
    expect((await load()).attention).toEqual([{ kind: "timesheet-missing", month: "2027-02-01" }]);

    givenTimesheets([timesheet("a", "2027-02-01", "PAID")]);
    expect(await kinds()).toEqual([]);
  });

  it("counts the orders that are not in order, and needs no central rate beside project ones", async () => {
    mocks.getPersonForAdmin.mockResolvedValue(person({ profileValue: "CONTRACTOR" }));
    mocks.listMemberRates.mockResolvedValue([{ ratePeriods: [] }]);
    mocks.findAssignments.mockResolvedValue([assignment("Atlas")]);
    mocks.listAssignmentRates.mockResolvedValue([
      {
        assignmentId: "Atlas",
        projectName: "Atlas",
        overrideRatePeriods: [rate("2026-01-01", null, "50")],
      },
    ]);
    mocks.listOrders.mockResolvedValue([
      { ended: false, state: "missing", amountDiffers: false },
      { ended: false, state: "signed", amountDiffers: true },
      { ended: false, state: "signed", amountDiffers: false, previousDiffers: true },
      { ended: false, state: "signed", amountDiffers: false, previousDiffers: false },
      { ended: true, state: "draft", amountDiffers: false },
    ]);
    expect((await load()).attention).toEqual([{ kind: "orders", count: 3 }]);

    mocks.findAssignments.mockResolvedValue([assignment("Atlas"), assignment("Vega")]);
    expect(await kinds()).toEqual(["rate-missing", "orders"]);
  });

  it("names each salary whose amendment is not in order, and never the amount", async () => {
    mocks.listAmendments.mockResolvedValue([
      amendment("2027-01-01", "missing"),
      amendment("2027-02-01", "draft"),
      amendment("2027-03-01", "unsigned"),
      amendment("2027-04-01", "signed", { amountDiffers: true }),
      // A wrong paper should not be signed.
      amendment("2027-05-01", "unsigned", { previousDiffers: true }),
      amendment("2027-06-01", "signed"),
    ]);
    const overview = await load();
    expect(overview.attention).toEqual([
      { kind: "amendment", effectiveFrom: "2027-01-01", problem: "missing" },
      { kind: "amendment", effectiveFrom: "2027-02-01", problem: "draft" },
      { kind: "amendment", effectiveFrom: "2027-03-01", problem: "unsigned" },
      { kind: "amendment", effectiveFrom: "2027-04-01", problem: "differs" },
      { kind: "amendment", effectiveFrom: "2027-05-01", problem: "differs" },
    ]);
    expect(JSON.stringify(overview)).not.toContain("987654");
    expect(mocks.listAmendments).toHaveBeenCalledWith(today, { memberId: ID });
  });

  it("asks for no amendment of a first salary, an unknown one, or one that has ended", async () => {
    mocks.listAmendments.mockResolvedValue([
      amendment("2027-01-01", "original"),
      amendment(null, "unknown"),
      amendment("2026-01-01", "unsigned", { ended: true }),
    ]);
    expect(await kinds()).toEqual([]);
  });

  it("asks for amendments of active employees only", async () => {
    mocks.listAmendments.mockResolvedValue([amendment("2027-01-01", "missing")]);
    mocks.getPersonForAdmin.mockResolvedValue(person({ state: "inactive" }));
    expect(await kinds()).toEqual([]);

    mocks.listAmendments.mockClear();
    mocks.getPersonForAdmin.mockResolvedValue(person({ profileValue: "CONTRACTOR" }));
    expect(await kinds()).toEqual([]);
    expect(mocks.listAmendments).not.toHaveBeenCalled();
  });

  it("asks nothing of somebody inactive but to close what is open", async () => {
    mocks.getPersonForAdmin.mockResolvedValue(
      person({ profileValue: "CONTRACTOR", state: "inactive" }),
    );
    mocks.listMemberRates.mockResolvedValue([{ ratePeriods: [] }]);
    mocks.listOrders.mockResolvedValue([{ ended: false, state: "missing" }]);
    givenTimesheets([timesheet("a", "2027-01-01", "ACCEPTED")]);
    expect(await kinds()).toEqual(["timesheet"]);
  });
});
