import { describe, expect, it } from "vitest";

import { getRevenueReport, type RevenueFilters } from "./revenue";
import { parseRevenueSearchParams, revenuePresets } from "./revenue-params";

const date = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const hourly = {
  id: "atlas",
  name: "Atlas",
  colorToken: "teal",
  billingType: "HOURLY",
  isInternal: false,
};
const fixed = { ...hourly, id: "vega", name: "Vega", billingType: "FIXED_FEE" };
const internal = { ...hourly, id: "ops", name: "Ops", isInternal: true };

type RateInput = [validFrom: string, validTo: string | null, hourlyRate: string, currency?: string];
const assignment = (
  id: string,
  memberId: string,
  project: typeof hourly,
  rates: RateInput[] = [],
  validFrom = "2026-01-01",
) => ({
  ...{ id, memberId, project, validFrom: date(validFrom) },
  member: { displayName: memberId, firstName: "", lastName: "", email: "" },
  clientRates: rates.map(([from, to, hourlyRate, currencyCode = "EUR"], index) => ({
    id: `${id}-${index}`,
    validFrom: date(from),
    validTo: to ? date(to) : null,
    ...{ hourlyRate, currencyCode },
  })),
});

type Entry = { on: string; day: string; hours: number; source?: string; billable?: boolean };
type FeeInput = { day: string; amount: string; currencyCode?: string; project?: typeof hourly };

function report(
  assignments: ReturnType<typeof assignment>[],
  entries: Entry[],
  fees: FeeInput[] = [],
  filters: Partial<RevenueFilters> = {},
) {
  return getRevenueReport(
    { from: "2026-10", to: "2026-11", ...filters },
    {
      db: {
        timeEntry: {
          groupBy: async () =>
            entries.map(({ on, day, hours, source = "GRID", billable = true }) => ({
              ...{ projectAssignmentId: on, localDate: date(day), source, billable },
              _sum: { durationMinutes: hours * 60 },
            })),
        },
        projectAssignment: { findMany: async () => assignments },
        projectFee: {
          findMany: async () =>
            fees.map(({ day, amount, currencyCode = "EUR", project = fixed }) => ({
              ...{ feeDate: date(day), amount, currencyCode, project },
            })),
        },
      } as never,
    },
  );
}

const eur = (amount: string) => [{ currencyCode: "EUR", amount }];

describe("getRevenueReport", () => {
  it("prices the last day of a rate and the first day of the next one", async () => {
    const result = await report(
      [
        assignment("a", "Anna", hourly, [
          ["2026-01-01", "2026-10-16", "80"],
          ["2026-10-16", null, "90.50"],
        ]),
      ],
      [
        { on: "a", day: "2026-10-15", hours: 2 },
        { on: "a", day: "2026-10-16", hours: 3 },
      ],
    );
    expect(result.totals.revenue).toEqual(eur("431.50"));
    expect(result.lines).toEqual([
      expect.objectContaining({
        memberName: "Anna",
        rates: [
          { hourlyRate: "80", currencyCode: "EUR", minutes: 120 },
          { hourlyRate: "90.50", currencyCode: "EUR", minutes: 180 },
        ],
      }),
    ]);
  });

  it("tells hourly and fixed-fee projects apart, with and without a rate", async () => {
    const rate: RateInput[] = [["2026-01-01", null, "100"]];
    const result = await report(
      [
        assignment("hourly-rate", "Anna", hourly, rate),
        assignment("hourly-none", "Bence", hourly),
        assignment("fixed-none", "Bence", fixed),
        assignment("fixed-rate", "Anna", fixed, rate),
      ],
      ["hourly-rate", "hourly-none", "fixed-none", "fixed-rate"].map((on) => ({
        ...{ on, day: "2026-10-05", hours: 5 },
      })),
      [{ day: "2026-11-02", amount: "1500" }],
    );

    expect(result.projects).toEqual([
      expect.objectContaining({
        projectId: "atlas",
        missingRateMinutes: 300,
        revenue: eur("500.00"),
      }),
      expect.objectContaining({
        projectId: "vega",
        missingRateMinutes: 0,
        revenue: eur("2000.00"),
      }),
    ]);
    // The fee belongs to the project and the month, and to nobody in particular.
    expect(result.people.map(({ memberName, revenue }) => [memberName, revenue])).toEqual([
      ["Anna", eur("1000.00")],
      ["Bence", []],
    ]);
    expect(result.months.map(({ month, revenue }) => [month, revenue])).toEqual([
      ["2026-10", eur("1000.00")],
      ["2026-11", eur("1500.00")],
    ]);
    expect(result.fixedFees).toEqual([
      expect.objectContaining({
        ...{ projectId: "vega", fees: eur("1500.00"), minutes: 600 },
        effectiveRate: { currencyCode: "EUR", amount: "200.00" },
      }),
    ]);
  });

  it("keeps time the client does not pay for apart, also on internal projects", async () => {
    const rate: RateInput[] = [["2026-01-01", null, "100"]];
    const { totals } = await report(
      [assignment("a", "Anna", hourly, rate), assignment("b", "Anna", internal, rate)],
      [
        { on: "a", day: "2026-10-05", hours: 4 },
        { on: "a", day: "2026-10-05", hours: 1, billable: false },
        { on: "b", day: "2026-10-05", hours: 2 },
      ],
    );
    expect(totals).toEqual({
      ...{ billableMinutes: 240, nonBillableMinutes: 180, missingRateMinutes: 0 },
      revenue: eur("400.00"),
    });
  });

  it("never adds two currencies together", async () => {
    const result = await report(
      [
        assignment("a", "Anna", fixed, [["2026-01-01", null, "20000", "HUF"]]),
        assignment("b", "Bence", hourly, [["2026-01-01", null, "50"]]),
      ],
      [
        { on: "a", day: "2026-10-05", hours: 1 },
        { on: "b", day: "2026-10-05", hours: 1 },
      ],
      [{ day: "2026-10-01", amount: "300" }],
    );
    expect(result.totals.revenue).toEqual([
      { currencyCode: "EUR", amount: "350.00" },
      { currencyCode: "HUF", amount: "20000.00" },
    ]);
    expect(result.fixedFees[0]!.effectiveRate).toBeNull();
  });

  it("adds up to the same total in every table", async () => {
    const third: RateInput[] = [["2026-01-01", null, "33.33"]];
    const result = await report(
      [assignment("a", "Anna", hourly, third), assignment("b", "Bence", hourly, third)],
      ["2026-10-05", "2026-11-05"].flatMap((day) => [
        { on: "a", day, hours: 1 / 6 },
        { on: "b", day, hours: 1 / 6 },
      ]),
    );
    const sum = (rows: { revenue: { amount: string }[] }[]) =>
      rows.reduce((total, row) => total + Number(row.revenue[0]!.amount), 0).toFixed(2);

    for (const rows of [result.people, result.projects, result.months, result.lines]) {
      expect(sum(rows)).toBe(result.totals.revenue[0]!.amount);
    }
  });

  it("prices a declared month on its first day, or on the day the person joined", async () => {
    const result = await report(
      [
        assignment("late", "Anna", hourly, [["2026-10-12", null, "10"]], "2026-10-12"),
        assignment("change", "Bence", hourly, [
          ["2026-01-01", "2026-10-15", "10"],
          ["2026-10-15", null, "20"],
        ]),
        assignment("next-month", "Cili", hourly, [
          ["2026-01-01", "2026-11-01", "10"],
          ["2026-11-01", null, "20"],
        ]),
      ],
      ["late", "change", "next-month"].map((on) => ({
        ...{ on, day: "2026-10-01", hours: 100, source: "DECLARED" },
      })),
    );
    expect(result.totals).toMatchObject({ missingRateMinutes: 0, revenue: eur("3000.00") });
    expect(result.declaredRateChanges).toEqual([
      { memberName: "Bence", projectName: "Atlas", month: "2026-10" },
    ]);
  });

  it("leaves project fees out of a report about some people, and says so", async () => {
    const result = await report(
      [assignment("a", "Anna", fixed)],
      [{ on: "a", day: "2026-10-05", hours: 1 }],
      [{ day: "2026-10-01", amount: "300" }],
      { memberIds: ["Anna"] },
    );
    expect(result).toMatchObject({ feesLeftOut: true, fixedFees: [], totals: { revenue: [] } });
  });
});

describe("the period of a revenue report", () => {
  const today = "2027-01-04";
  const period = (params: Record<string, string>) => {
    const { from, to } = parseRevenueSearchParams(params, today);
    return [from, to];
  };

  it("is last month unless the address says otherwise", () => {
    expect(period({})).toEqual(["2026-12", "2026-12"]);
    expect(period({ from: "2026-13", to: "soon" })).toEqual(["2026-12", "2026-12"]);
    expect(period({ from: "2026-03" })).toEqual(["2026-03", "2026-03"]);
    expect(period({ from: "2026-06", to: "2026-02" })).toEqual(["2026-02", "2026-06"]);
  });

  it("drops an id Postgres would refuse", () => {
    const id = "0d5f6a1e-6f0a-4c58-9f0a-2f2f0c6b1a11";
    expect(parseRevenueSearchParams({ member: ["x", id] }, today).memberIds).toEqual([id]);
  });

  it("ends this year with the current month, before the fees planned for later", () => {
    const thisYear = revenuePresets("2026-06-10").find(({ id }) => id === "thisYear");
    expect(thisYear).toEqual({ id: "thisYear", from: "2026-01", to: "2026-06" });
  });

  it("offers last month across the turn of the year", () => {
    expect(revenuePresets(today).map(({ from, to }) => `${from}..${to}`)).toEqual([
      ...["2026-12..2026-12", "2027-01..2027-01", "2027-01..2027-01", "2026-01..2026-12"],
    ]);
  });
});
