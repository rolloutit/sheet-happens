import { findPeriodOn, type DatedPeriod } from "@/src/lib/rate-periods";
import {
  getRevenueItems,
  reportProjectWhere,
  type ProjectBillingType,
  type RevenueFilters,
} from "@/src/server/client-billing";
import {
  addMonthsToDay,
  memberName,
  parseDay,
  toIsoDay as toDay,
} from "@/src/server/client-billing/values";
import { prisma } from "@/src/server/db/client";
import { listSalaryPeriods, type SalaryPeriod } from "@/src/server/salaries";

import { listEmployerContributions, MARGIN_CURRENCY, toMonth } from "./settings";

/** Everything in forints. */
export type MarginFigures = {
  minutes: number;
  revenue: string;
  cost: string;
  /** Null while something is missing: half of the costs would look like a splendid margin. */
  margin: string | null;
  /** The margin as a part of the revenue. Null without revenue as well. */
  marginRatio: number | null;
};

export type MarginPersonRow = MarginFigures & { memberId: string; memberName: string };
export type MarginProjectRow = MarginFigures & {
  projectId: string;
  projectName: string;
  projectColorToken: string;
  billingType: ProjectBillingType;
  isInternal: boolean;
};
export type MarginMonthRow = MarginFigures & { month: string };

export type MarginReport = {
  from: string;
  to: string;
  currencyCode: string;
  totals: MarginFigures;
  /** Without the fixed-fee projects, whose fee belongs to nobody in particular. */
  people: MarginPersonRow[];
  projects: MarginProjectRow[];
  months: MarginMonthRow[];
  /** Fixed-fee projects are missing from the whole report, because it is about some people only. */
  fixedFeeLeftOut: boolean;
  /**
   * Salaries of employees who logged nothing in a month. In none of the figures above. The cost is null
   * while a contribution or an exchange rate for it is missing.
   */
  unlogged: { cost: string | null; people: number } | null;
  missing: {
    /** Billable time without a client rate. */
    clientRateMinutes: number;
    /** Contractors whose hourly rate is not known for some of their time. */
    rates: string[];
    /** Employees whose salary is not known for some of their time. */
    salaries: string[];
    /** Months without an employer contribution. */
    contributionMonths: string[];
  };
  /** Every foreign currency the period needs, with the rate when there is one. */
  exchangeRates: { month: string; currencyCode: string; hufRate: string | null }[];
};

type MarginDb = Pick<
  typeof prisma,
  | "timeEntry"
  | "projectAssignment"
  | "projectFee"
  | "project"
  | "member"
  | "timesheetSnapshotLine"
  | "baseSalaryPeriod"
  | "employerContributionRate"
  | "monthlyExchangeRate"
>;

const periodSelect = {
  select: { id: true, validFrom: true, validTo: true, hourlyRate: true, currencyCode: true },
} as const;

/**
 * Revenue less pay, for whole months.
 *
 * A contractor costs what their timesheet says, or their rate on the day while the month is not
 * submitted yet. An employee costs their salary and the employer's contribution, divided over the
 * month's projects by hours, so paid leave is carried by the days that were worked. The running month
 * counts salary up to today, like the hours.
 */
export async function getMarginReport(
  filters: RevenueFilters,
  today: string,
  deps: { db?: MarginDb } = {},
): Promise<MarginReport> {
  const db = deps.db ?? prisma;
  const { from, to, memberIds = [] } = filters;
  const range = { gte: parseDay(`${from}-01`), lt: parseDay(`${nextMonth(to)}-01`) };
  const projectWhere = reportProjectWhere(filters);
  const limited = Object.keys(projectWhere).length > 0;
  const onlyMembers = memberIds.length > 0 ? { in: [...memberIds] } : undefined;

  const [revenue, contributions, exchangeRates, entries] = await Promise.all([
    getRevenueItems(filters, { db }),
    listEmployerContributions({ db }),
    db.monthlyExchangeRate.findMany({ where: { month: range } }),
    // Never limited to a project: a salary is divided over everything its owner did that month.
    db.timeEntry.groupBy({
      by: [
        "memberId",
        "projectId",
        "projectAssignmentId",
        "localDate",
        "source",
        "lockedByTimesheetRevisionId",
      ],
      where: {
        ...{ deletedAt: null, localDate: range },
        ...(onlyMembers ? { memberId: onlyMembers } : {}),
      },
      _sum: { durationMinutes: true },
    }),
  ]);
  const unique = (values: (string | null)[]) => [
    ...new Set(values.filter((value): value is string => value !== null)),
  ];
  const revisionIds = unique(entries.map((entry) => entry.lockedByTimesheetRevisionId));

  const [projects, members, assignments, submitted] = await Promise.all([
    db.project.findMany({
      where: {
        AND: [
          projectWhere,
          {
            id: {
              in: unique([
                ...entries.map((entry) => entry.projectId),
                ...revenue.items.map((item) => item.projectId),
              ]),
            },
          },
        ],
      },
      select: { id: true, name: true, colorToken: true, billingType: true, isInternal: true },
    }),
    db.member.findMany({
      where: {
        OR: [
          { id: { in: unique(entries.map((entry) => entry.memberId)) } },
          {
            ...(onlyMembers ? { id: onlyMembers } : {}),
            OR: [
              { currentProfile: "EMPLOYEE" },
              { profilePeriods: { some: { profile: "EMPLOYEE", validFrom: { lt: range.lt } } } },
            ],
          },
        ],
      },
      select: {
        ...{ id: true, displayName: true, firstName: true, lastName: true, email: true },
        ...{ currentProfile: true, deletedAt: true, defaultRatePeriods: periodSelect },
        profilePeriods: { select: { id: true, profile: true, validFrom: true, validTo: true } },
        employmentSchedules: { select: { validFrom: true, validTo: true } },
      },
    }),
    db.projectAssignment.findMany({
      where: { id: { in: unique(entries.map((entry) => entry.projectAssignmentId)) } },
      select: { id: true, overrideRates: periodSelect },
    }),
    db.timesheetSnapshotLine.groupBy({
      by: ["memberId", "projectId", "localDate", "currencyCode"],
      where: { timesheetRevisionId: { in: revisionIds }, localDate: range },
      _sum: { lineAmount: true },
    }),
  ]);
  const salaries = await listSalaryPeriods(
    db,
    members.map((member) => member.id),
  );

  // --- From here on it is arithmetic.
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const memberById = new Map(
    members.map((member) => [
      member.id,
      {
        id: member.id,
        name: memberName(member),
        currentProfile: member.currentProfile,
        profiles: member.profilePeriods.map(toPeriod),
        rates: member.defaultRatePeriods.map(toPeriod),
        archivedOn: member.deletedAt ? toDay(member.deletedAt) : null,
        schedules: member.employmentSchedules.map(({ validFrom, validTo }) => ({
          from: toDay(validFrom),
          lastDay: validTo ? toDay(validTo) : null,
        })),
        salary: salaries.get(member.id) ?? [],
      },
    ]),
  );
  type Member = typeof memberById extends Map<string, infer Value> ? Value : never;
  const overrides = new Map(
    assignments.map(({ id, overrideRates }) => [id, overrideRates.map(toPeriod)]),
  );
  const money = new Exchange(exchangeRates);

  const total = new Tally();
  const people = new Map<string, Tally>();
  const byProject = new Map<string, Tally>();
  const months = new Map<string, Tally>();
  let fixedFeeLeftOut = false;

  /** Where a part of the work, the revenue or the cost counts. Nowhere when it is out of scope. */
  const talliesFor = (projectId: string, month: string, memberId: string | null) => {
    const project = projectById.get(projectId);
    if (!project) return [];
    const fixedFee = project.billingType === "FIXED_FEE";
    if (fixedFee && memberIds.length > 0) {
      fixedFeeLeftOut = true;
      return [];
    }
    return [
      total,
      tallyOf(byProject, projectId),
      tallyOf(months, month),
      ...(memberId && !fixedFee ? [tallyOf(people, memberId)] : []),
    ];
  };

  for (const { projectId, month, memberId, cents, currencyCode } of revenue.items) {
    const tallies = talliesFor(projectId, month, memberId);
    if (tallies.length === 0) continue;
    const huf = money.convert(cents, currencyCode, month);
    for (const tally of tallies) tally.addRevenue(huf);
  }
  let clientRateMinutes = 0;
  for (const { projectId, month, memberId, minutes } of revenue.missing) {
    const tallies = talliesFor(projectId, month, memberId);
    if (tallies.length > 0) clientRateMinutes += minutes;
    for (const tally of tallies) tally.incomplete = true;
  }

  const unknownRates = new Set<string>();
  const unknownSalaries = new Set<string>();
  const contributionMonths = new Set<string>();

  /** Hours of each employee, by month and project. */
  const employed = new Map<string, Map<string, { minutes: number; unpaidDay: boolean }>>();

  for (const entry of entries) {
    const { memberId, projectId } = entry;
    const minutes = entry._sum.durationMinutes ?? 0;
    const member = memberById.get(memberId);
    if (!member || minutes === 0) continue;
    const day = toDay(entry.localDate);
    const month = day.slice(0, 7);
    const tallies = talliesFor(projectId, month, memberId);
    for (const tally of tallies) tally.minutes += minutes;

    // Submitting locks a whole month, also the days before somebody became a contractor in it.
    const submittedWork = entry.lockedByTimesheetRevisionId !== null;
    if (profileOn(member, day) === "EMPLOYEE") {
      const key = `${memberId}:${month}`;
      const worked = employed.get(key) ?? new Map();
      employed.set(key, worked);
      const part = worked.get(projectId) ?? { minutes: 0, unpaidDay: false };
      worked.set(projectId, part);
      part.minutes += minutes;
      // A declared month sits on its 1st even when the person joined later in it.
      const days = entry.source === "DECLARED" ? daysOf(month) : [day];
      if (!submittedWork && !days.some((each) => salaryOn(member, each))) part.unpaidDay = true;
      continue;
    }

    // A submitted timesheet is what the contractor is paid by; its lines are added below.
    if (submittedWork || tallies.length === 0) continue;
    const rate =
      findPeriodOn(overrides.get(entry.projectAssignmentId) ?? [], day) ??
      findPeriodOn(member.rates, day);
    if (!rate) {
      unknownRates.add(member.name);
      for (const tally of tallies) tally.incomplete = true;
      continue;
    }
    const cents = Math.round((toCents(rate.hourlyRate) * minutes) / 60);
    const huf = money.convert(cents, rate.currencyCode, month);
    for (const tally of tallies) tally.addCost(huf);
  }

  for (const line of submitted) {
    const month = toMonth(line.localDate);
    const tallies = talliesFor(line.projectId, month, line.memberId);
    if (tallies.length === 0) continue;
    const cents = toCents(line._sum.lineAmount ?? 0);
    const huf = money.convert(cents, line.currencyCode, month);
    for (const tally of tallies) tally.addCost(huf);
  }

  const contributionOn = (day: string) =>
    contributions.filter(({ month }) => `${month}-01` <= day).at(-1)?.percent;

  /** What an employee costs in a month, up to today. */
  const costOf = (member: Member, month: string) => {
    const byCurrency = new Map<string, number>();
    let contributionKnown = true;
    const days = daysOf(month);
    for (const day of days) {
      const salary = day <= today ? salaryOn(member, day) : null;
      if (!salary) continue;
      const percent = contributionOn(day);
      if (percent === undefined) contributionKnown = false;
      const cents = (toCents(salary.amount) / days.length) * (1 + Number(percent ?? 0) / 100);
      byCurrency.set(salary.currencyCode, (byCurrency.get(salary.currencyCode) ?? 0) + cents);
    }
    return { byCurrency, contributionKnown };
  };

  for (const [key, worked] of employed) {
    const [memberId, month] = key.split(":") as [string, string];
    const parts = [...worked].sort(([left], [right]) => left.localeCompare(right));
    // Nothing of this month is on the page, so nothing of it is asked for either.
    if (parts.every(([projectId]) => talliesFor(projectId, month, memberId).length === 0)) continue;

    const member = memberById.get(memberId)!;
    const { byCurrency, contributionKnown } = costOf(member, month);
    if (!contributionKnown) contributionMonths.add(month);
    const converted = [...byCurrency].map(([code, cents]) =>
      money.convert(Math.round(cents), code, month),
    );
    const known = contributionKnown && !converted.includes(null);
    const cost = converted.reduce<number>((sum, cents) => sum + (cents ?? 0), 0);

    const allMinutes = parts.reduce((sum, [, part]) => sum + part.minutes, 0);
    let minutesSoFar = 0;
    let costSoFar = 0;
    for (const [projectId, { minutes, unpaidDay }] of parts) {
      minutesSoFar += minutes;
      // Rounded on the running sum, so the parts add up to the whole.
      const share = Math.round((cost * minutesSoFar) / allMinutes) - costSoFar;
      costSoFar += share;
      const tallies = talliesFor(projectId, month, memberId);
      if (unpaidDay && tallies.length > 0) unknownSalaries.add(member.name);
      for (const tally of tallies) {
        tally.addCost(share);
        if (!known || unpaidDay) tally.incomplete = true;
      }
    }
  }

  const unlogged = { cost: 0, known: true, people: new Set<string>() };
  for (const member of limited ? [] : memberById.values()) {
    for (const month of monthsBetween(from, to)) {
      if (employed.has(`${member.id}:${month}`)) continue;
      const { byCurrency, contributionKnown } = costOf(member, month);
      if (byCurrency.size === 0) continue;
      if (!contributionKnown) {
        contributionMonths.add(month);
        unlogged.known = false;
      }
      unlogged.people.add(member.id);
      for (const [code, cents] of byCurrency) {
        const huf = money.convert(Math.round(cents), code, month);
        if (huf === null) unlogged.known = false;
        else unlogged.cost += huf;
      }
    }
  }

  return {
    ...{ from, to, currencyCode: MARGIN_CURRENCY, totals: total.figures() },
    people: [...people]
      .map(([memberId, tally]) => ({
        ...{ memberId, memberName: memberById.get(memberId)?.name ?? "" },
        ...tally.figures(),
      }))
      .sort((left, right) => left.memberName.localeCompare(right.memberName, "hu")),
    projects: [...byProject]
      .map(([projectId, tally]) => {
        const { name, colorToken, billingType, isInternal } = projectById.get(projectId)!;
        return {
          ...{ projectId, projectName: name, projectColorToken: colorToken },
          ...{ billingType, isInternal, ...tally.figures() },
        };
      })
      .sort((left, right) => left.projectName.localeCompare(right.projectName, "hu")),
    months: [...months]
      .map(([month, tally]) => ({ month, ...tally.figures() }))
      .sort((left, right) => left.month.localeCompare(right.month)),
    fixedFeeLeftOut,
    unlogged:
      unlogged.people.size > 0
        ? {
            cost: unlogged.known ? fromCents(unlogged.cost) : null,
            people: unlogged.people.size,
          }
        : null,
    missing: {
      clientRateMinutes,
      rates: sortNames(unknownRates),
      salaries: sortNames(unknownSalaries),
      contributionMonths: [...contributionMonths].sort(),
    },
    exchangeRates: money.needed(),
  };
}

class Tally {
  minutes = 0;
  incomplete = false;
  private revenue = 0;
  private cost = 0;

  addRevenue(cents: number | null) {
    if (cents === null) this.incomplete = true;
    else this.revenue += cents;
  }

  addCost(cents: number | null) {
    if (cents === null) this.incomplete = true;
    else this.cost += cents;
  }

  figures(): MarginFigures {
    const { minutes, revenue, cost, incomplete } = this;
    return {
      ...{ minutes, revenue: fromCents(revenue), cost: fromCents(cost) },
      margin: incomplete ? null : fromCents(revenue - cost),
      marginRatio: incomplete || revenue === 0 ? null : (revenue - cost) / revenue,
    };
  }
}

function tallyOf(tallies: Map<string, Tally>, key: string) {
  const tally = tallies.get(key) ?? new Tally();
  tallies.set(key, tally);
  return tally;
}

/** Converts to forints, and remembers which rates it was asked for. */
class Exchange {
  private readonly rates: Map<string, string>;
  private readonly asked = new Map<string, MarginReport["exchangeRates"][number]>();

  constructor(rates: { month: Date; currencyCode: string; hufRate: { toString(): string } }[]) {
    this.rates = new Map(
      rates.map((rate) => [`${toMonth(rate.month)}:${rate.currencyCode}`, rate.hufRate.toString()]),
    );
  }

  convert(cents: number, currencyCode: string, month: string) {
    if (currencyCode === MARGIN_CURRENCY) return cents;
    const key = `${month}:${currencyCode}`;
    const hufRate = this.rates.get(key) ?? null;
    this.asked.set(key, { month, currencyCode, hufRate });
    return hufRate === null ? null : Math.round(cents * Number(hufRate));
  }

  needed() {
    return [...this.asked]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, rate]) => rate);
  }
}

type Profile = "EMPLOYEE" | "CONTRACTOR";

/** Hours from an older system can be older than the first profile on record, which then holds for them. */
function profileOn(
  member: { profiles: (DatedPeriod & { profile: Profile })[]; currentProfile: Profile },
  day: string,
) {
  const [first] = [...member.profiles].sort((left, right) =>
    left.validFrom.localeCompare(right.validFrom),
  );
  if (first && day < first.validFrom) return first.profile;
  return findPeriodOn(member.profiles, day)?.profile ?? member.currentProfile;
}

/**
 * Nobody ends the salary of somebody who leaves, but their work schedule or their account does end. A
 * day between two schedules is not paid either. A salary from before the first schedule is.
 */
function salaryOn(
  member: {
    salary: SalaryPeriod[];
    archivedOn: string | null;
    schedules: { from: string; lastDay: string | null }[];
  },
  day: string,
) {
  const { archivedOn, schedules } = member;
  if (archivedOn !== null && day > archivedOn) return null;
  const employed =
    schedules.every(({ from }) => day < from) ||
    schedules.some(({ from, lastDay }) => from <= day && (lastDay === null || day <= lastDay));
  return employed ? findPeriodOn(member.salary, day) : null;
}

function toPeriod<T extends { id: string; validFrom: Date; validTo: Date | null }>(
  period: T,
): Omit<T, keyof DatedPeriod> & DatedPeriod {
  return {
    ...period,
    validFrom: toDay(period.validFrom),
    validTo: period.validTo ? toDay(period.validTo) : null,
  };
}

function monthsBetween(from: string, to: string) {
  const months: string[] = [];
  for (let month = from; month <= to; month = nextMonth(month)) months.push(month);
  return months;
}

function daysOf(month: string) {
  const count =
    (parseDay(`${nextMonth(month)}-01`).getTime() - parseDay(`${month}-01`).getTime()) / 86_400_000;
  return Array.from(
    { length: count },
    (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`,
  );
}

const sortNames = (names: Set<string>) =>
  [...names].sort((left, right) => left.localeCompare(right, "hu"));
const nextMonth = (month: string) => addMonthsToDay(`${month}-01`, 1).slice(0, 7);
const toCents = (amount: { toString(): string }) => Math.round(Number(amount.toString()) * 100);
const fromCents = (cents: number) => (cents / 100).toFixed(2);
