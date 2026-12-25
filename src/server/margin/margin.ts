import { findPeriodOn, type DatedPeriod } from "@/src/lib/rate-periods";
import { schedulePeriodOn } from "@/src/lib/work-schedules";
import { listSchedulePeriods } from "@/src/server/attendance/schedules";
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
import {
  basePayOf,
  daysOf,
  isEmployeeOn,
  normOf,
  profileOn,
  salaryOn,
  splitSalary,
  type Employment,
} from "@/src/server/cost-split";
import { prisma } from "@/src/server/db/client";
import { getHolidayCoverage } from "@/src/server/leave/holidays";
import { getRestTargets } from "@/src/server/quick/rest-targets";
import { listSalaryPeriods } from "@/src/server/salaries";

import { listEmployerContributions, MARGIN_CURRENCY, toMonth } from "./settings";

/** Everything in forints. */
export type MarginFigures = {
  minutes: number;
  revenue: string;
  /** What contractors charge, and the gross salary of employees. */
  pay: string;
  /** What the employer pays on top of the salaries. */
  contribution: string;
  /** The two together. */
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
/** Salary that is on no project: leave, sick days, time not logged, and people who log nothing. */
export type MarginRestRow = MarginFigures & {
  /** The cost type it goes to in QUiCK, when one is set. */
  costTypeId: string | null;
  costTypeName: string | null;
};

export type MarginReport = {
  from: string;
  to: string;
  currencyCode: string;
  totals: MarginFigures;
  /** Without the fixed-fee projects, whose fee belongs to nobody in particular. */
  people: MarginPersonRow[];
  projects: MarginProjectRow[];
  /** Next to the projects, and in the totals. Empty in a report on some projects only. */
  rest: MarginRestRow[];
  months: MarginMonthRow[];
  /** Fixed-fee projects are missing from the whole report, because it is about some people only. */
  fixedFeeLeftOut: boolean;
  /** The rest of the salaries is missing from the whole report, because it is about some projects only. */
  restLeftOut: boolean;
  /** Employees who have neither a salary on record nor any hours, so the cost is without them. */
  withoutSalary: string[];
  /** Without the public holidays of a year, the norm hours are too many. */
  holidaysMissing: boolean;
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

type MarginDeps = {
  db?: MarginDb;
  schedules?: typeof listSchedulePeriods;
  holidays?: typeof getHolidayCoverage;
  restTargets?: typeof getRestTargets;
};

const periodSelect = {
  select: { id: true, validFrom: true, validTo: true, hourlyRate: true, currencyCode: true },
} as const;

/**
 * Revenue less pay, for whole months.
 *
 * A contractor costs what their timesheet says, or their rate on the day while the month is not
 * submitted yet. An employee costs their salary, divided like in the QUiCK split: over the larger of
 * the norm and the logged hours, with the rest on no project. The employer's contribution follows the
 * salary. The running month counts salary and norm up to today.
 */
export async function getMarginReport(
  filters: RevenueFilters,
  today: string,
  deps: MarginDeps = {},
): Promise<MarginReport> {
  const {
    db = prisma,
    schedules: loadSchedules = listSchedulePeriods,
    holidays: loadHolidays = getHolidayCoverage,
    restTargets: loadRestTargets = getRestTargets,
  } = deps;
  const { from, to, memberIds = [] } = filters;
  const range = { gte: parseDay(`${from}-01`), lt: parseDay(`${nextMonth(to)}-01`) };
  const projectWhere = reportProjectWhere(filters);
  const limited = Object.keys(projectWhere).length > 0;
  const onlyMembers = memberIds.length > 0 ? { in: [...memberIds] } : undefined;

  const [revenue, contributions, exchangeRates, coverage, restTargetOf, entries] =
    await Promise.all([
      getRevenueItems(filters, { db }),
      listEmployerContributions({ db }),
      db.monthlyExchangeRate.findMany({ where: { month: range } }),
      loadHolidays(`${from}-01`, daysOf(to).at(-1)!),
      loadRestTargets(),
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

  const [members, assignments, submitted] = await Promise.all([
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
  const listedIds = members.map((member) => member.id);
  const [projects, salaries, schedules] = await Promise.all([
    db.project.findMany({
      where: {
        AND: [
          projectWhere,
          {
            id: {
              in: unique([
                ...entries.map((entry) => entry.projectId),
                ...revenue.items.map((item) => item.projectId),
                ...members.map((member) => restTargetOf(member.id).projectId),
              ]),
            },
          },
        ],
      },
      select: { id: true, name: true, colorToken: true, billingType: true, isInternal: true },
    }),
    listSalaryPeriods(db, listedIds),
    loadSchedules(listedIds),
  ]);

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
        schedules: schedules.get(member.id) ?? [],
        salary: salaries.get(member.id) ?? [],
      },
    ]),
  );
  const overrides = new Map(
    assignments.map(({ id, overrideRates }) => [id, overrideRates.map(toPeriod)]),
  );
  const money = new Exchange(exchangeRates);

  const total = new Tally();
  const people = new Map<string, Tally>();
  const byProject = new Map<string, Tally>();
  const months = new Map<string, Tally>();
  /** By cost type; the empty key is for salary without one. */
  const rest = new Map<string, Tally>();
  const costTypeNames = new Map<string, string>();
  let fixedFeeLeftOut = false;
  let restLeftOut = false;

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

  /** The rest of a salary counts on a project when its cost type stands for that one only. */
  const restTalliesFor = (memberId: string, month: string) => {
    const { costType, projectId } = restTargetOf(memberId);
    if (projectId) return talliesFor(projectId, month, memberId);
    if (limited) {
      restLeftOut = true;
      return [];
    }
    if (costType) costTypeNames.set(costType.id, costType.name);
    return [
      total,
      tallyOf(rest, costType?.id ?? ""),
      tallyOf(months, month),
      tallyOf(people, memberId),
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
    for (const tally of tallies) tally.addPay(huf);
  }

  for (const line of submitted) {
    const month = toMonth(line.localDate);
    const tallies = talliesFor(line.projectId, month, line.memberId);
    if (tallies.length === 0) continue;
    const cents = toCents(line._sum.lineAmount ?? 0);
    const huf = money.convert(cents, line.currencyCode, month);
    for (const tally of tallies) tally.addPay(huf);
  }

  const percentOn = (day: string) =>
    contributions.filter(({ month }) => `${month}-01` <= day).at(-1)?.percent;
  const holidays = new Set(coverage.holidays.map(({ date }) => date));

  const withoutSalary = new Set<string>();
  for (const member of memberById.values()) {
    for (const month of monthsBetween(from, to)) {
      const worked = employed.get(`${member.id}:${month}`);
      let contributionKnown = true;
      const pays = basePayOf(member, month, {
        until: today,
        percentOn: (day) => {
          const percent = percentOn(day);
          if (percent === undefined) contributionKnown = false;
          return Number(percent ?? 0);
        },
      });

      for (const [projectId, { unpaidDay }] of worked ?? []) {
        if (!unpaidDay) continue;
        const tallies = talliesFor(projectId, month, member.id);
        if (tallies.length > 0) unknownSalaries.add(member.name);
        for (const tally of tallies) tally.incomplete = true;
      }
      if (pays.length === 0) {
        if (!worked && !limited && isScheduledIn(member, month, today)) {
          withoutSalary.add(member.name);
        }
        continue;
      }

      const hours = [...(worked ?? [])].map(([projectId, { minutes }]) => ({ projectId, minutes }));
      const norm = normOf(member, month, { holidays, until: today });
      for (const { currencyCode, grossCents, contributionCents } of pays) {
        const split = (cents: number) =>
          splitSalary({ grossCents: cents, currencyCode, worked: hours, normMinutes: norm });
        const gross = split(grossCents);
        const contribution = split(contributionCents);
        const shares = gross.lines.map(({ projectId, cents }, index) => ({
          tallies: talliesFor(projectId, month, member.id),
          ...{ pay: cents, contribution: contribution.lines[index]!.cents },
        }));
        if (gross.restCents !== 0) {
          shares.push({
            tallies: restTalliesFor(member.id, month),
            ...{ pay: gross.restCents, contribution: contribution.restCents },
          });
        }
        for (const { tallies, pay, contribution: onTop } of shares) {
          // Nothing is asked for a part that is not on the page.
          if (tallies.length === 0) continue;
          if (!contributionKnown) contributionMonths.add(month);
          const payHuf = money.convert(pay, currencyCode, month);
          const onTopHuf = money.convert(onTop, currencyCode, month);
          for (const tally of tallies) {
            tally.addPay(payHuf);
            tally.addContribution(contributionKnown ? onTopHuf : null);
          }
        }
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
    rest: [...rest]
      .map(([costTypeId, tally]) => ({
        costTypeId: costTypeId || null,
        ...{ costTypeName: costTypeNames.get(costTypeId) ?? null, ...tally.figures() },
      }))
      .sort((left, right) =>
        (left.costTypeName ?? "").localeCompare(right.costTypeName ?? "", "hu"),
      ),
    months: [...months]
      .map(([month, tally]) => ({ month, ...tally.figures() }))
      .sort((left, right) => left.month.localeCompare(right.month)),
    ...{ fixedFeeLeftOut, restLeftOut },
    withoutSalary: sortNames(withoutSalary),
    holidaysMissing: coverage.missingYears.length > 0,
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
  private pay = 0;
  private contribution = 0;

  addRevenue(cents: number | null) {
    if (cents === null) this.incomplete = true;
    else this.revenue += cents;
  }

  addPay(cents: number | null) {
    if (cents === null) this.incomplete = true;
    else this.pay += cents;
  }

  addContribution(cents: number | null) {
    if (cents === null) this.incomplete = true;
    else this.contribution += cents;
  }

  figures(): MarginFigures {
    const { minutes, revenue, pay, contribution, incomplete } = this;
    const cost = pay + contribution;
    return {
      ...{ minutes, revenue: fromCents(revenue), cost: fromCents(cost) },
      ...{ pay: fromCents(pay), contribution: fromCents(contribution) },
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

function toPeriod<T extends { id: string; validFrom: Date; validTo: Date | null }>(
  period: T,
): Omit<T, keyof DatedPeriod> & DatedPeriod {
  return {
    ...period,
    validFrom: toDay(period.validFrom),
    validTo: period.validTo ? toDay(period.validTo) : null,
  };
}

/** Under contract for some of the month, so somebody whose salary should be on record. */
const isScheduledIn = (member: Employment, month: string, today: string) =>
  daysOf(month).some(
    (day) =>
      day <= today && isEmployeeOn(member, day) && schedulePeriodOn(member.schedules, day) !== null,
  );

function monthsBetween(from: string, to: string) {
  const months: string[] = [];
  for (let month = from; month <= to; month = nextMonth(month)) months.push(month);
  return months;
}

const sortNames = (names: Set<string>) =>
  [...names].sort((left, right) => left.localeCompare(right, "hu"));
const nextMonth = (month: string) => addMonthsToDay(`${month}-01`, 1).slice(0, 7);
const toCents = (amount: { toString(): string }) => Math.round(Number(amount.toString()) * 100);
const fromCents = (cents: number) => (cents / 100).toFixed(2);
