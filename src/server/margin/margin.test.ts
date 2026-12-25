import { describe, expect, it } from "vitest";

import type { SchedulePeriod, WorkSchedulePresetValue } from "@/src/lib/work-schedules";
import type { RevenueFilters } from "@/src/server/client-billing";
import { normMinutes, splitSalary } from "@/src/server/cost-split";
import type { RestTarget } from "@/src/server/quick/rest-targets";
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
  /** Full time, unless it says otherwise. */
  schedules?: [from: string, lastDay: string | null, preset?: WorkSchedulePresetValue][];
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
  holidays?: string[];
  /** Where the rest of a salary goes, by person. */
  rest?: Record<string, RestTarget>;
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
          .map(({ id, profile = "CONTRACTOR", profiles, rates, deletedAt }) => ({
            ...{ id, displayName: id, firstName: "", lastName: "", email: "" },
            ...{ currentProfile: profile, deletedAt: deletedAt ? date(deletedAt) : null },
            defaultRatePeriods: hourly(rates),
            profilePeriods: (profiles ?? [["2026-01-01", null, profile]]).map(
              ([from, to, value], index) => period([from, to, { profile: value }], index),
            ),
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
    schedules: async () =>
      new Map(
        people.map(({ id, schedules = [] }) => [
          id,
          schedules.map(
            ([validFrom, validTo, preset = "FULL_40"]) =>
              ({ validFrom, validTo, preset }) satisfies SchedulePeriod,
          ) as never,
        ]),
      ),
    holidays: async () => ({
      holidays: (world.holidays ?? []).map((day) => ({ date: day, localName: "", name: "" })),
      missingYears: [],
    }),
    restTargets: async () => (id) => world.rest?.[id] ?? { costType: null, projectId: null },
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
      ...{ pay: "130000.00", contribution: "0.00" },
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

  /** October 2026 has 22 working days: 176 hours. */
  const spread: Work[] = [
    { who: "Anna", on: "atlas", day: "2026-10-05", hours: 88 },
    { who: "Anna", on: "nova", day: "2026-10-06", hours: 22 },
    { who: "Anna", on: "ops", day: "2026-10-07", hours: 22 },
  ];
  const spreadRates = { "Anna:atlas": open, "Anna:nova": open };

  it("divides a salary over the norm, and leaves the rest on no project", async () => {
    const world: World = { people: [employee], work: spread, clientRates: spreadRates };
    const result = await report(world);
    // A half, two eighths and a quarter that is left, of 620,000 and of 62,000 on top.
    expect(
      result.projects.map((row) => [row.projectId, row.pay, row.contribution, row.margin]),
    ).toEqual([
      ["atlas", "310000.00", "31000.00", "1419000.00"],
      ["nova", "77500.00", "7750.00", "354750.00"],
      ["ops", "77500.00", "7750.00", "-85250.00"],
    ]);
    expect(result.rest).toEqual([
      {
        ...{ costTypeId: null, costTypeName: null, minutes: 0, revenue: "0.00" },
        ...{ pay: "155000.00", contribution: "15500.00", cost: "170500.00" },
        ...{ margin: "-170500.00", marginRatio: null },
      },
    ]);
    expect(result.totals).toMatchObject({ pay: "620000.00", cost: "682000.00" });
    // A person costs their whole salary, wherever it goes.
    expect(result.people.map((row) => row.cost)).toEqual(["682000.00"]);
    expect(result.months.map((row) => row.cost)).toEqual(["682000.00"]);

    // A project's cost does not depend on which projects the report is about.
    const one = await report(world, { projectIds: ["atlas"] });
    expect(one.totals).toMatchObject({ cost: "341000.00", minutes: 88 * 60 });
    expect(one).toMatchObject({ rest: [], restLeftOut: true });
    expect(result.restLeftOut).toBe(false);
  });

  it("without the contribution, is the QUiCK split", async () => {
    const people: Person[] = [
      { ...employee, schedules: [["2025-01-01", null, "PART_30"]] },
      { ...employee, id: "Dora", salaries: [["2026-01-01", null, "777777"]] },
    ];
    const work: Work[] = [...spread, { who: "Dora", on: "atlas", day: "2026-10-05", hours: 7 }];
    const result = await report({ people, work, holidays: ["2026-10-23"] });
    const month = { month: "2026-10", holidays: new Set(["2026-10-23"]) };
    const anna = splitSalary({
      ...{ grossCents: 62_000_000, currencyCode: "HUF" },
      worked: spread.map(({ on, hours }) => ({ projectId: on, minutes: hours * 60 })),
      normMinutes: normMinutes({
        ...{ schedules: [{ preset: "PART_30", validFrom: "2025-01-01", validTo: null }], ...month },
      }),
    });
    const dora = splitSalary({
      ...{ grossCents: 77_777_700, currencyCode: "HUF", normMinutes: 21 * 8 * 60 },
      worked: [{ projectId: "atlas", minutes: 7 * 60 }],
    });
    const cents = (amount: string) => Math.round(Number(amount) * 100);
    expect(result.projects.map((row) => [row.projectId, cents(row.pay)])).toEqual([
      ["atlas", anna.lines[0]!.cents + dora.lines[0]!.cents],
      ["nova", anna.lines[1]!.cents],
      ["ops", anna.lines[2]!.cents],
    ]);
    expect(result.rest.map((row) => cents(row.pay))).toEqual([anna.restCents + dora.restCents]);
  });

  it("divides over the logged hours when there are more of them than the norm", async () => {
    const work = spread.map((entry) => ({ ...entry, hours: entry.hours * 2 }));
    const result = await report({ people: [employee], work });
    expect(result.projects.map((row) => row.pay)).toEqual(["413333.00", "103334.00", "103333.00"]);
    expect(result.rest).toEqual([]);
  });

  it("puts the rest on the project of its cost type, or under the name of the type", async () => {
    const people = [employee, { ...employee, id: "Dora" }, { ...employee, id: "Emma" }];
    const office = { id: "office", name: "Office" };
    const world: World = {
      ...{ people, work: spread },
      rest: {
        Anna: { costType: { id: "nova", name: "Nova" }, projectId: "nova" },
        // Nobody logged on this one, and it is a project of the report all the same.
        Dora: { costType: { id: "vega", name: "Vega" }, projectId: "vega" },
        Emma: { costType: office, projectId: null },
      },
    };
    const result = await report(world);
    expect(result.projects.map((row) => [row.projectId, row.pay, row.minutes])).toEqual([
      ["atlas", "310000.00", 88 * 60],
      ["nova", "232500.00", 22 * 60],
      ["ops", "77500.00", 22 * 60],
      ["vega", "620000.00", 0],
    ]);
    expect(result.rest).toHaveLength(1);
    expect(result.rest[0]).toMatchObject({
      ...{ costTypeId: "office", costTypeName: "Office", pay: "620000.00" },
    });
    expect(result.totals.pay).toBe("1860000.00");

    const nova = await report(world, { projectIds: ["nova"] });
    expect(nova.totals.pay).toBe("232500.00");
  });

  it("follows a raise, a new contribution and the days gone by in the running month", async () => {
    const work: Work[] = [{ who: "Anna", on: "atlas", day: "2026-10-05", hours: 32 }];
    const raise: Rate[] = [
      ["2026-01-01", "2026-10-11", "310000"],
      ["2026-10-11", null, "620000"],
    ];
    const people = [{ ...employee, salaries: raise }];
    // Ten days at 10,000 and twenty-one at 20,000 a day, and 10%.
    const whole = await report({ people, work });
    expect(whole.totals.cost).toBe("572000.00");
    // Up to the 12th: 140,000 for eight working days, half of which were logged.
    const running = await report({ people, work }, {}, "2026-10-12");
    expect(running.totals).toMatchObject({ pay: "140000.00", contribution: "14000.00" });
    expect(running.projects[0]!.pay).toBe("70000.00");

    const later = await report({
      ...{ people: [employee], work },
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
    // And from then on they cost nothing, and nobody asks for their salary.
    const next = await report(
      { people: [scheduled], work: [] },
      { from: "2026-11", to: "2026-11" },
    );
    expect(next).toMatchObject({ rest: [], withoutSalary: [], totals: { cost: "0.00" } });
  });

  it("pays nobody between two employments", async () => {
    const schedules: Person["schedules"] = [
      ["2026-03-01", "2026-03-31"],
      ["2026-10-22", null],
    ];
    const people = [{ ...employee, schedules }];
    const away = await report({ people, work: [] }, { from: "2026-04", to: "2026-09" });
    expect(away).toMatchObject({ rest: [], withoutSalary: [] });
    const back = await report({ people, work: [] });
    expect(back.totals.cost).toBe("220000.00");
    // The first schedule may have been entered later than the salary.
    const before = await report({ people, work: [] }, { from: "2026-02", to: "2026-02" });
    expect(before.totals.cost).toBe("682000.00");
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

  it("counts the salary of somebody who logged nothing", async () => {
    const world: World = { people: [employee, contractor], work: [] };
    const result = await report(world, { to: "2026-11" });
    expect(result.projects).toEqual([]);
    expect(result.rest.map((row) => row.cost)).toEqual(["1364000.00"]);
    expect(result.people.map((row) => [row.memberId, row.minutes, row.cost])).toEqual([
      ["Anna", 0, "1364000.00"],
    ]);
    expect(result.totals.margin).toBe("-1364000.00");

    // Half of a cost is not a margin to show.
    const early = await report({ ...world, contributions: [] });
    expect(early.missing.contributionMonths).toEqual(["2026-10"]);
    expect(early.totals).toMatchObject({ pay: "620000.00", margin: null });
    const inEuros: Person = { ...employee, salaries: [["2026-01-01", null, "2000", "EUR"]] };
    const unconverted = await report({ people: [inEuros], work: [] });
    expect(unconverted.exchangeRates).toEqual([
      { month: "2026-10", currencyCode: "EUR", hufRate: null },
    ]);
    expect(unconverted.totals.margin).toBeNull();
    // With a project filter it is on no page, so nothing is asked for.
    const other = await report({ people: [inEuros], work: [] }, { projectIds: ["atlas"] });
    expect(other).toMatchObject({ rest: [], restLeftOut: true, exchangeRates: [] });
  });

  it("names an employee without a salary and without hours, and keeps the margin", async () => {
    const people: Person[] = [
      { ...{ id: "Dora", profile: "EMPLOYEE" }, schedules: [["2026-01-01", null]] },
      { ...{ id: "Emma", profile: "EMPLOYEE" }, schedules: [["2026-11-01", null]] },
    ];
    const result = await report({ people, work: [] });
    expect(result.withoutSalary).toEqual(["Dora"]);
    expect(result.totals.margin).toBe("0.00");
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
