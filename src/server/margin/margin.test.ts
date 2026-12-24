import { describe, expect, it } from "vitest";

import type { RevenueFilters } from "@/src/server/client-billing";
import { getMarginReport } from "./margin";
import { saveExchangeRates, setEmployerContribution } from "./settings";

const date = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const period = ([validFrom, validTo, rest]: [string, string | null, object], index: number) => ({
  ...{ id: `p${index}`, validFrom: date(validFrom), validTo: validTo ? date(validTo) : null },
  ...rest,
});

const PROJECTS = {
  atlas: { billingType: "HOURLY", isInternal: false },
  nova: { billingType: "HOURLY", isInternal: false },
  vega: { billingType: "FIXED_FEE", isInternal: false },
  ops: { billingType: "HOURLY", isInternal: true },
} as const;
type ProjectId = keyof typeof PROJECTS;
const project = (id: ProjectId) => ({ id, name: id, colorToken: "teal", ...PROJECTS[id] });

type Rate = [from: string, to: string | null, amount: string, currency?: string];
type Person = {
  id: string;
  profile?: "EMPLOYEE" | "CONTRACTOR";
  /** Earlier profiles, when there was a change. */
  profiles?: [from: string, to: string | null, profile: "EMPLOYEE" | "CONTRACTOR"][];
  rates?: Rate[];
  salaries?: Rate[];
  schedules?: [from: string, lastDay: string | null][];
  deletedAt?: string;
};
type Work = {
  who: string;
  on: ProjectId;
  day: string;
  hours: number;
  declared?: boolean;
  /** What the submitted timesheet holds for it. */
  submitted?: { amount: string; currencyCode: string };
};
type World = {
  people: Person[];
  work: Work[];
  /** By person and project. */
  clientRates?: Record<string, Rate[]>;
  overrides?: Record<string, Rate[]>;
  fees?: { on: ProjectId; day: string; amount: string; currencyCode: string }[];
  contributions?: [month: string, percent: string][];
  exchange?: [month: string, currencyCode: string, hufRate: string][];
};

const hourly = (rates: Rate[] = []) =>
  rates.map(([from, to, hourlyRate, currencyCode = "HUF"], index) =>
    period([from, to, { hourlyRate, currencyCode }], index),
  );

function report(world: World, filters: Partial<RevenueFilters> = {}, today = "2026-12-24") {
  const { people, work, clientRates = {}, overrides = {}, fees = [] } = world;
  const inScope = (id: string) => !filters.projectIds || filters.projectIds.includes(id);
  const ofMember = (id: string) => !filters.memberIds || filters.memberIds.includes(id);
  const entries = work.filter(({ who }) => ofMember(who));
  const db = {
    timeEntry: {
      // The revenue asks by assignment, the margin by person.
      groupBy: async ({ by }: { by: string[] }) =>
        entries
          .filter(({ on }) => by.includes("memberId") || inScope(on))
          .map(({ who, on, day, hours, declared, submitted }) => ({
            ...{ memberId: who, projectId: on, projectAssignmentId: `${who}:${on}` },
            ...{ localDate: date(day), source: declared ? "DECLARED" : "GRID", billable: true },
            lockedByTimesheetRevisionId: submitted ? "revision" : null,
            _sum: { durationMinutes: hours * 60 },
          })),
    },
    projectAssignment: {
      findMany: async () =>
        [...new Set(entries.map(({ who, on }) => `${who}:${on}`))].map((id) => {
          const [memberId, on] = id.split(":") as [string, ProjectId];
          return {
            ...{ id, memberId, project: project(on), validFrom: date("2026-01-01") },
            member: { displayName: memberId, firstName: "", lastName: "", email: "" },
            clientRates: hourly(clientRates[id]),
            overrideRates: hourly(overrides[id]),
          };
        }),
    },
    projectFee: {
      findMany: async () =>
        fees
          .filter(({ on }) => inScope(on))
          .map(({ on, day, ...fee }) => ({ ...fee, feeDate: date(day), project: project(on) })),
    },
    project: {
      findMany: async () =>
        (Object.keys(PROJECTS) as ProjectId[]).filter(inScope).map((id) => project(id)),
    },
    member: {
      findMany: async () =>
        people
          .filter(({ id }) => ofMember(id))
          .map(({ id, profile = "CONTRACTOR", profiles, rates, schedules = [], deletedAt }) => ({
            ...{ id, displayName: id, firstName: "", lastName: "", email: "" },
            ...{ currentProfile: profile, deletedAt: deletedAt ? date(deletedAt) : null },
            defaultRatePeriods: hourly(rates),
            profilePeriods: (profiles ?? [["2026-01-01", null, profile]]).map(
              ([from, to, value], index) => period([from, to, { profile: value }], index),
            ),
            employmentSchedules: schedules.map(([from, lastDay]) => ({
              ...{ validFrom: date(from), validTo: lastDay ? date(lastDay) : null },
            })),
          })),
    },
    timesheetSnapshotLine: {
      groupBy: async () =>
        entries.flatMap(({ who, on, day, submitted }) =>
          submitted
            ? [
                {
                  ...{ memberId: who, projectId: on, localDate: date(day) },
                  currencyCode: submitted.currencyCode,
                  _sum: { lineAmount: submitted.amount },
                },
              ]
            : [],
        ),
    },
    baseSalaryPeriod: {
      findMany: async () =>
        people.flatMap(({ id, salaries = [] }) =>
          salaries.map(([from, to, monthlyAmount, currencyCode = "HUF"], index) => ({
            memberId: id,
            ...period([from, to, { monthlyAmount, currencyCode }], index),
          })),
        ),
    },
    employerContributionRate: {
      findMany: async () =>
        (world.contributions ?? [["2026-01", "10"]]).map(([month, percent]) => ({
          ...{ id: month, validFrom: date(`${month}-01`), percent },
        })),
    },
    monthlyExchangeRate: {
      findMany: async () =>
        (world.exchange ?? []).map(([month, currencyCode, hufRate]) => ({
          ...{ month: date(`${month}-01`), currencyCode, hufRate },
        })),
    },
  };
  return getMarginReport({ from: "2026-10", to: "2026-10", ...filters }, today, {
    db: db as never,
  });
}

const contractor: Person = { id: "Bence", rates: [["2026-01-01", null, "5000"]] };
const employee: Person = {
  ...{ id: "Anna", profile: "EMPLOYEE" as const },
  salaries: [["2026-01-01", null, "620000"]],
};
const open: Rate[] = [["2026-01-01", null, "20000"]];

describe("getMarginReport", () => {
  it("takes a contractor's own rate from the client's, and prefers the project's rate", async () => {
    const result = await report({
      people: [contractor],
      work: [
        { who: "Bence", on: "atlas", day: "2026-10-05", hours: 10 },
        { who: "Bence", on: "nova", day: "2026-10-06", hours: 10 },
      ],
      clientRates: { "Bence:atlas": open, "Bence:nova": open },
      overrides: { "Bence:nova": [["2026-01-01", null, "8000"]] },
    });
    expect(result.projects.map((row) => [row.projectId, row.cost, row.margin])).toEqual([
      ["atlas", "50000.00", "150000.00"],
      ["nova", "80000.00", "120000.00"],
    ]);
    expect(result.totals).toEqual({
      ...{ minutes: 1200, revenue: "400000.00", cost: "130000.00", margin: "270000.00" },
      marginRatio: 0.675,
    });
  });

  it("costs submitted work what its timesheet says, whatever the rate is now", async () => {
    const submitted = { amount: "41000", currencyCode: "HUF" };
    const result = await report({
      people: [contractor],
      work: [{ who: "Bence", on: "atlas", day: "2026-10-05", hours: 10, submitted }],
      clientRates: { "Bence:atlas": open },
    });
    expect(result.totals).toMatchObject({ cost: "41000.00", margin: "159000.00" });
  });

  it("divides a salary with the contribution by hours, internal work included", async () => {
    const world: World = {
      people: [employee],
      work: [
        { who: "Anna", on: "atlas", day: "2026-10-05", hours: 30 },
        { who: "Anna", on: "nova", day: "2026-10-06", hours: 20 },
        { who: "Anna", on: "ops", day: "2026-10-07", hours: 10 },
      ],
      clientRates: { "Anna:atlas": open, "Anna:nova": open },
    };
    const result = await report(world);
    // 620,000 and 10% on top, by 30 : 20 : 10.
    expect(result.projects.map((row) => [row.projectId, row.cost, row.margin])).toEqual([
      ["atlas", "341000.00", "259000.00"],
      ["nova", "227333.33", "172666.67"],
      ["ops", "113666.67", "-113666.67"],
    ]);
    expect(result.totals.cost).toBe("682000.00");

    // A project's cost does not depend on which projects the report is about.
    const one = await report(world, { projectIds: ["atlas"] });
    expect(one.totals).toMatchObject({ cost: "341000.00", minutes: 1800 });
  });

  it("follows a raise, a new contribution and the days gone by in the running month", async () => {
    const work: Work[] = [{ who: "Anna", on: "atlas", day: "2026-10-05", hours: 10 }];
    const clientRates = { "Anna:atlas": open };
    const raise: Rate[] = [
      ["2026-01-01", "2026-10-11", "310000"],
      ["2026-10-11", null, "620000"],
    ];
    const people = [{ ...employee, salaries: raise }];
    // Ten days at 10,000 and twenty-one at 20,000 a day, and 10%.
    const whole = await report({ people, work, clientRates });
    expect(whole.totals.cost).toBe("572000.00");
    const running = await report({ people, work, clientRates }, {}, "2026-10-12");
    expect(running.totals.cost).toBe("154000.00");

    const later = await report({
      ...{ people: [employee], work, clientRates },
      contributions: [
        ["2026-01", "10"],
        ["2026-10", "20"],
        ["2026-11", "30"],
      ],
    });
    expect(later.totals.cost).toBe("744000.00");
  });

  it("stops the salary of somebody who left", async () => {
    const work: Work[] = [{ who: "Anna", on: "atlas", day: "2026-10-05", hours: 10 }];
    const clientRates = { "Anna:atlas": open };
    const schedules: Person["schedules"] = [
      ["2025-01-01", "2025-12-31"],
      ["2026-01-01", "2026-10-10"],
    ];
    const scheduled = { ...employee, schedules };
    expect((await report({ people: [scheduled], work, clientRates })).totals.cost).toBe(
      "220000.00",
    );
    const archived: Person = {
      ...{ ...employee, schedules: [["2026-01-01", null]], deletedAt: "2026-10-20" },
    };
    expect((await report({ people: [archived], work, clientRates })).totals.cost).toBe("440000.00");
    // And from then on it is not listed as a salary without hours either.
    const next = await report(
      { people: [scheduled], work: [] },
      { from: "2026-11", to: "2026-11" },
    );
    expect(next.unlogged).toBeNull();
  });

  it("pays nobody between two employments", async () => {
    const schedules: Person["schedules"] = [
      ["2026-03-01", "2026-03-31"],
      ["2026-10-22", null],
    ];
    const people = [{ ...employee, schedules }];
    const away = await report({ people, work: [] }, { from: "2026-04", to: "2026-09" });
    expect(away.unlogged).toBeNull();
    const back = await report({ people, work: [] });
    expect(back.unlogged).toEqual({ cost: "220000.00", people: 1 });
    // The first schedule may have been entered later than the salary.
    const before = await report({ people, work: [] }, { from: "2026-02", to: "2026-02" });
    expect(before.unlogged).toEqual({ cost: "682000.00", people: 1 });
  });

  it("finds the salary of a declared month that somebody joined later", async () => {
    const work: Work[] = [
      { who: "Anna", on: "atlas", day: "2026-10-01", hours: 10, declared: true },
    ];
    const joined: Person = { ...employee, salaries: [["2026-10-22", null, "620000"]] };
    const world: World = { people: [joined], work, clientRates: { "Anna:atlas": open } };
    const result = await report(world);
    expect(result.missing.salaries).toEqual([]);
    expect(result.totals).toMatchObject({ cost: "220000.00", margin: "-20000.00" });
    const never = await report({ ...world, people: [{ ...employee, salaries: [] }] });
    expect(never.missing.salaries).toEqual(["Anna"]);
  });

  it("takes hours from before the first profile for what somebody started as", async () => {
    const result = await report({
      people: [
        {
          ...{ id: "Anna", profile: "EMPLOYEE" as const, rates: contractor.rates },
          profiles: [
            ["2026-12-01", null, "EMPLOYEE"],
            ["2026-11-01", "2026-12-01", "CONTRACTOR"],
          ],
        },
      ],
      work: [{ who: "Anna", on: "atlas", day: "2026-10-05", hours: 10 }],
      clientRates: { "Anna:atlas": open },
    });
    expect(result.totals).toMatchObject({ cost: "50000.00", margin: "150000.00" });
  });

  it("keeps the salary of a month that was submitted after a change to contractor", async () => {
    const submitted = { amount: "50000", currencyCode: "HUF" };
    const result = await report({
      people: [
        {
          ...{ id: "Anna", rates: contractor.rates },
          profiles: [
            ["2026-01-01", "2026-10-11", "EMPLOYEE"],
            ["2026-10-11", null, "CONTRACTOR"],
          ],
          salaries: [["2026-01-01", "2026-10-11", "620000"]],
        },
      ],
      work: [
        { who: "Anna", on: "atlas", day: "2026-10-05", hours: 10, submitted },
        { who: "Anna", on: "atlas", day: "2026-10-12", hours: 10, submitted },
      ],
      clientRates: { "Anna:atlas": open },
    });
    // Both lines of the timesheet, and ten days of salary and contribution.
    expect(result.totals).toMatchObject({ cost: "320000.00", margin: "80000.00" });
    expect(result.unlogged).toBeNull();
  });

  it("knows on which day somebody was an employee and when a contractor", async () => {
    const result = await report({
      people: [
        {
          ...{ id: "Anna", profile: "EMPLOYEE" as const, rates: contractor.rates },
          profiles: [
            ["2026-01-01", "2026-10-22", "CONTRACTOR"],
            ["2026-10-22", null, "EMPLOYEE"],
          ],
          salaries: [["2026-10-22", null, "620000"]],
        },
      ],
      work: [
        { who: "Anna", on: "atlas", day: "2026-10-21", hours: 10 },
        { who: "Anna", on: "atlas", day: "2026-10-22", hours: 10 },
      ],
      clientRates: { "Anna:atlas": open },
    });
    // 50,000 by the hour, then ten days of salary and contribution.
    expect(result.totals).toMatchObject({ cost: "270000.00", margin: "130000.00" });
  });

  it("converts each month at its own rate, and asks for the ones it needs", async () => {
    const eur: Rate[] = [["2026-01-01", null, "50", "EUR"]];
    const world: World = {
      people: [contractor],
      work: [
        { who: "Bence", on: "atlas", day: "2026-10-05", hours: 10 },
        { who: "Bence", on: "atlas", day: "2026-11-05", hours: 10 },
      ],
      clientRates: { "Bence:atlas": eur },
      exchange: [["2026-10", "EUR", "400.5"]],
    };
    const result = await report(world, { to: "2026-11" });
    expect(result.months.map((row) => [row.month, row.revenue, row.margin])).toEqual([
      ["2026-10", "200250.00", "150250.00"],
      ["2026-11", "0.00", null],
    ]);
    expect(result.totals.margin).toBeNull();
    expect(result.exchangeRates).toEqual([
      { month: "2026-10", currencyCode: "EUR", hufRate: "400.5" },
      { month: "2026-11", currencyCode: "EUR", hufRate: null },
    ]);
  });

  it("shows no margin where a pay, a contribution or a client rate is missing", async () => {
    const result = await report({
      people: [{ id: "Bence" }, { ...employee, salaries: [] }, { ...contractor, id: "Cili" }],
      work: [
        { who: "Bence", on: "atlas", day: "2026-10-05", hours: 1 },
        { who: "Anna", on: "atlas", day: "2026-10-05", hours: 1 },
        { who: "Cili", on: "atlas", day: "2026-10-05", hours: 1 },
        { who: "Cili", on: "nova", day: "2026-10-05", hours: 2 },
      ],
      clientRates: { "Bence:atlas": open, "Anna:atlas": open, "Cili:nova": open },
    });
    expect(result.missing).toEqual({
      ...{ clientRateMinutes: 60, rates: ["Bence"], salaries: ["Anna"], contributionMonths: [] },
    });
    expect(result.projects.map((row) => [row.projectId, row.margin])).toEqual([
      ["atlas", null],
      ["nova", "30000.00"],
    ]);

    const early = await report({
      ...{ people: [employee], contributions: [["2026-11", "10"]] },
      work: [{ who: "Anna", on: "atlas", day: "2026-10-05", hours: 1 }],
      clientRates: { "Anna:atlas": open },
    });
    expect(early.missing.contributionMonths).toEqual(["2026-10"]);
    expect(early.totals.margin).toBeNull();
  });

  it("keeps fixed-fee projects out of the people, and out of a report on some of them", async () => {
    const world: World = {
      people: [contractor],
      work: [
        { who: "Bence", on: "atlas", day: "2026-10-05", hours: 10 },
        { who: "Bence", on: "vega", day: "2026-10-06", hours: 10 },
      ],
      clientRates: { "Bence:atlas": open },
      fees: [{ on: "vega", day: "2026-10-31", amount: "300000", currencyCode: "HUF" }],
    };
    const result = await report(world);
    expect(result.projects.map((row) => [row.projectId, row.margin])).toEqual([
      ["atlas", "150000.00"],
      ["vega", "250000.00"],
    ]);
    expect(result.people.map((row) => row.margin)).toEqual(["150000.00"]);
    expect(result).toMatchObject({ fixedFeeLeftOut: false, totals: { margin: "400000.00" } });

    const one = await report(world, { memberIds: ["Bence"] });
    expect(one).toMatchObject({ fixedFeeLeftOut: true, totals: { margin: "150000.00" } });
  });

  it("names a salary without logged hours apart, and never in a project's report", async () => {
    const world: World = { people: [employee, contractor], work: [] };
    const result = await report(world, { to: "2026-11" });
    expect(result.unlogged).toEqual({ cost: "1364000.00", people: 1 });
    expect(result.totals.cost).toBe("0.00");
    expect((await report(world, { projectIds: ["atlas"] })).unlogged).toBeNull();

    // Half of a salary is not an amount to show.
    const early = await report({ ...world, contributions: [] });
    expect(early.unlogged).toEqual({ cost: null, people: 1 });
    const inEuros: Person = { ...employee, salaries: [["2026-01-01", null, "2000", "EUR"]] };
    const unconverted = await report({ people: [inEuros], work: [] });
    expect(unconverted.unlogged).toEqual({ cost: null, people: 1 });
  });
});

describe("margin settings", () => {
  const actor = { actorMemberId: "admin" };
  const db = { $transaction: async () => expect.unreachable("nothing may be written") } as never;

  it.each(["", "-1", "100.01", "13.555", "abc"])(
    "refuses %s as a contribution",
    async (percent) => {
      await expect(
        setEmployerContribution({ month: "2026-10", percent }, actor, { db }),
      ).rejects.toThrow("invalid_percent");
    },
  );

  it.each([
    ["2026-10", "HUF", "1"],
    ["2026-10", "EUR", "0"],
    ["2026-10", "EUR", "400.55555"],
    ["2026-13", "EUR", "400"],
  ])("refuses the exchange rate %s %s %s", async (month, currencyCode, hufRate) => {
    await expect(
      saveExchangeRates([{ month, currencyCode, hufRate }], actor, { db }),
    ).rejects.toThrow(/invalid_/);
  });
});
