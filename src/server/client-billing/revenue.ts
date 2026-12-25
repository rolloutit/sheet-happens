import { isEffectivelyBillable } from "@/src/lib/billable";
import { findPeriodOn, type DatedPeriod } from "@/src/lib/rate-periods";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";

import type { ProjectBillingType } from "./client-rates";
import { addMonthsToDay, memberName, parseDay, toIsoDay } from "./values";

export type RevenueFilters = {
  /** Whole months, `YYYY-MM`, both included: a declared month cannot be cut in half. */
  from: string;
  to: string;
  projectIds?: readonly string[];
  projectGroupIds?: readonly string[];
  memberIds?: readonly string[];
};

export type Money = { currencyCode: string; amount: string };

export type RevenueFigures = {
  billableMinutes: number;
  nonBillableMinutes: number;
  /** Billable time on hourly projects that no client rate covers. Part of the billable minutes. */
  missingRateMinutes: number;
  /** One amount per currency, never added together. */
  revenue: Money[];
};

export type RevenuePersonRow = RevenueFigures & { memberId: string; memberName: string };
export type RevenueProjectRow = RevenueFigures & {
  projectId: string;
  projectName: string;
  projectColorToken: string;
  billingType: ProjectBillingType;
};
export type RevenueMonthRow = RevenueFigures & { month: string };
/** One person on one project: what an outgoing invoice lists. */
export type RevenueLineRow = RevenueFigures &
  Omit<RevenueProjectRow, keyof RevenueFigures> & {
    memberId: string;
    memberName: string;
    /** The rates used, in the order they came into force. */
    rates: { hourlyRate: string; currencyCode: string; minutes: number }[];
  };

export type FixedFeeRow = {
  projectId: string;
  projectName: string;
  projectColorToken: string;
  fees: Money[];
  /** Every hour spent, billable or not: this is what the fee has to pay for. */
  minutes: number;
  /** All the revenue of the project for one hour. Null without a fee or hours, or in two currencies. */
  effectiveRate: Money | null;
};

export type RevenueReport = {
  from: string;
  to: string;
  totals: RevenueFigures;
  people: RevenuePersonRow[];
  projects: RevenueProjectRow[];
  months: RevenueMonthRow[];
  lines: RevenueLineRow[];
  fixedFees: FixedFeeRow[];
  /** The report is about some people only, so project fees, which belong to nobody, are not in it. */
  feesLeftOut: boolean;
  /** Months declared as one number although the client rate changed during them. */
  declaredRateChanges: { memberName: string; projectName: string; month: string }[];
};

type RevenueDb = Pick<typeof prisma, "timeEntry" | "projectAssignment" | "projectFee">;

/**
 * What the clients pay for a period, worked out now from the rate history: correcting a past rate
 * changes past revenue. Unlike the time reports it has the declared monthly hours in it.
 */
export async function getRevenueReport(
  filters: RevenueFilters,
  deps: { db?: RevenueDb } = {},
): Promise<RevenueReport> {
  const { days, assignments, fees } = await load(filters, deps.db ?? prisma);
  return buildReport(filters, days, assignments, fees);
}

/** The same revenue in small parts, for the margin: a project's month, and whose work it was. */
export type RevenueItem = {
  month: string;
  projectId: string;
  /** Null for a project fee, which belongs to nobody. */
  memberId: string | null;
  cents: number;
  currencyCode: string;
};

export async function getRevenueItems(
  filters: RevenueFilters,
  deps: { db?: RevenueDb } = {},
): Promise<{
  items: RevenueItem[];
  missing: (Omit<RevenueItem, "cents" | "currencyCode"> & { minutes: number })[];
}> {
  const { days, assignments, fees } = await load(filters, deps.db ?? prisma);
  const { time, priced } = priceTime(days, assignments);
  const work = priced.map(({ assignment, month, rate, cents }) => ({
    ...{ month, cents, currencyCode: rate.currencyCode },
    ...{ projectId: assignment.project.id, memberId: assignment.memberId },
  }));
  const paid = (filters.memberIds ?? []).length > 0 ? [] : fees;

  return {
    items: [
      ...work,
      ...paid.map(({ month, cents, currencyCode, project }) => ({
        ...{ month, cents, currencyCode, projectId: project.id, memberId: null },
      })),
    ],
    missing: time
      .filter(({ kind }) => kind === "missingRate")
      .map(({ assignment, month, minutes }) => ({
        ...{ month, minutes, projectId: assignment.project.id, memberId: assignment.memberId },
      })),
  };
}

/** The projects a report is limited to. */
export function reportProjectWhere({
  projectIds = [],
  projectGroupIds = [],
}: Pick<RevenueFilters, "projectIds" | "projectGroupIds">) {
  return {
    ...(projectIds.length > 0 ? { id: { in: [...projectIds] } } : {}),
    ...(projectGroupIds.length > 0
      ? { groupProjects: { some: { projectGroupId: { in: [...projectGroupIds] } } } }
      : {}),
  } satisfies Prisma.ProjectWhereInput;
}

async function load(filters: RevenueFilters, db: RevenueDb) {
  const { from, to, memberIds = [] } = filters;
  const range = { gte: parseDay(`${from}-01`), lt: parseDay(firstOfNextMonth(to)) };
  const projectWhere = reportProjectWhere(filters);

  const [days, fees] = await Promise.all([
    db.timeEntry.groupBy({
      by: ["projectAssignmentId", "localDate", "source", "billable"],
      where: {
        deletedAt: null,
        localDate: range,
        project: projectWhere,
        ...(memberIds.length > 0 ? { memberId: { in: [...memberIds] } } : {}),
      },
      _sum: { durationMinutes: true },
    }),
    db.projectFee.findMany({
      where: { feeDate: range, project: { ...projectWhere, isInternal: false } },
      select: { feeDate: true, amount: true, currencyCode: true, project: projectSelect },
    }),
  ]);
  const assignments = await db.projectAssignment.findMany({
    where: { id: { in: [...new Set(days.map((day) => day.projectAssignmentId))] } },
    select: {
      id: true,
      validFrom: true,
      memberId: true,
      member: { select: { displayName: true, firstName: true, lastName: true, email: true } },
      project: projectSelect,
      clientRates: {
        orderBy: { validFrom: "asc" },
        select: { id: true, validFrom: true, validTo: true, hourlyRate: true, currencyCode: true },
      },
    },
  });

  return {
    days: days.map((day) => ({
      assignmentId: day.projectAssignmentId,
      day: toIsoDay(day.localDate),
      declared: day.source === "DECLARED",
      billable: day.billable,
      minutes: day._sum.durationMinutes ?? 0,
    })),
    assignments: new Map(
      assignments.map((assignment) => [
        assignment.id,
        {
          memberId: assignment.memberId,
          memberName: memberName(assignment.member),
          firstDay: toIsoDay(assignment.validFrom),
          project: assignment.project,
          rates: assignment.clientRates.map((rate) => ({
            id: rate.id,
            validFrom: toIsoDay(rate.validFrom),
            validTo: rate.validTo ? toIsoDay(rate.validTo) : null,
            hourlyRate: rate.hourlyRate.toString(),
            currencyCode: rate.currencyCode,
          })),
        },
      ]),
    ),
    fees: fees.map((fee) => ({
      month: toIsoDay(fee.feeDate).slice(0, 7),
      cents: toCents(fee.amount.toString()),
      currencyCode: fee.currencyCode,
      project: fee.project,
    })),
  };
}

const projectSelect = {
  select: { id: true, name: true, colorToken: true, billingType: true, isInternal: true },
} satisfies { select: Prisma.ProjectSelect };

type Project = Prisma.ProjectGetPayload<typeof projectSelect>;
type Rate = DatedPeriod & { hourlyRate: string; currencyCode: string };
type Assignment = {
  memberId: string;
  memberName: string;
  firstDay: string;
  project: Project;
  rates: Rate[];
};
type Day = {
  assignmentId: string;
  day: string;
  declared: boolean;
  billable: boolean;
  minutes: number;
};
type Fee = { month: string; cents: number; currencyCode: string; project: Project };

type TimeKind = "billable" | "nonBillable" | "missingRate";

/** What the client pays for each day of work, and which of it nobody has a rate for. */
function priceTime(days: Day[], assignments: Map<string, Assignment>) {
  const time: { assignment: Assignment; month: string; kind: TimeKind; minutes: number }[] = [];
  /** What one invoice line would hold: a person's month on a project at one rate. */
  const priced = new Map<
    string,
    { assignment: Assignment; month: string; rate: Rate; minutes: number }
  >();
  const declaredRateChanges: RevenueReport["declaredRateChanges"] = [];

  for (const { assignmentId, day, declared, billable, minutes } of days) {
    const assignment = assignments.get(assignmentId);
    if (!assignment || minutes === 0) continue;
    const { project, rates, firstDay } = assignment;
    const month = day.slice(0, 7);

    if (!isEffectivelyBillable({ billable }, project)) {
      time.push({ assignment, month, kind: "nonBillable", minutes });
      continue;
    }
    // A declared month sits on its 1st even when the person joined later in it.
    const rate = findPeriodOn(rates, declared && day < firstDay ? firstDay : day);
    const optional = project.billingType === "FIXED_FEE";
    time.push({ assignment, month, kind: rate || optional ? "billable" : "missingRate", minutes });
    if (!rate) continue;

    if (declared && rate.validTo !== null && rate.validTo < firstOfNextMonth(month)) {
      const { memberName } = assignment;
      declaredRateChanges.push({ memberName, projectName: project.name, month });
    }
    const key = `${assignmentId}:${month}:${rate.id}`;
    const known = priced.get(key);
    if (known) known.minutes += minutes;
    else priced.set(key, { assignment, month, rate, minutes });
  }

  return {
    time,
    // Rounded once, here, so every table adds up to the same total.
    priced: [...priced.values()].map((line) => ({
      ...line,
      cents: Math.round((toCents(line.rate.hourlyRate) * line.minutes) / 60),
    })),
    declaredRateChanges,
  };
}

function buildReport(
  { from, to, memberIds = [] }: RevenueFilters,
  days: Day[],
  assignments: Map<string, Assignment>,
  allFees: Fee[],
): RevenueReport {
  const fees = memberIds.length > 0 ? [] : allFees;
  const total = new Tally();
  const people = new Tallies<{ memberId: string; memberName: string }>();
  const projects = new Tallies<Project>();
  const months = new Tallies<string>();
  const lines = new Tallies<Assignment>();
  const { time, priced, declaredRateChanges } = priceTime(days, assignments);

  const talliesFor = (assignment: Assignment, month: string) => [
    total,
    people.of(assignment.memberId, assignment),
    projects.of(assignment.project.id, assignment.project),
    months.of(month, month),
    lines.of(lineKey(assignment), assignment),
  ];

  for (const { assignment, month, kind, minutes } of time) {
    for (const tally of talliesFor(assignment, month)) {
      if (kind === "nonBillable") tally.nonBillableMinutes += minutes;
      else tally.billableMinutes += minutes;
      if (kind === "missingRate") tally.missingRateMinutes += minutes;
    }
  }

  const usedRates = new Map<string, Map<string, { rate: Rate; minutes: number }>>();
  for (const { assignment, month, rate, minutes, cents } of priced) {
    for (const tally of talliesFor(assignment, month)) tally.add(cents, rate.currencyCode);

    const used = usedRates.get(lineKey(assignment)) ?? new Map();
    usedRates.set(lineKey(assignment), used);
    used.set(rate.id, { rate, minutes: (used.get(rate.id)?.minutes ?? 0) + minutes });
  }

  const feeTallies = new Tallies<Project>();
  for (const { project, month, cents, currencyCode } of fees) {
    for (const tally of [
      total,
      projects.of(project.id, project),
      months.of(month, month),
      feeTallies.of(project.id, project),
    ]) {
      tally.add(cents, currencyCode);
    }
  }

  return {
    from,
    to,
    totals: total.figures(),
    people: people
      .rows(({ memberId, memberName }) => ({ memberId, memberName }))
      .sort((left, right) => left.memberName.localeCompare(right.memberName, "hu")),
    projects: projects.rows(describeProject).sort(byProject),
    months: months
      .rows((month) => ({ month }))
      .sort((left, right) => left.month.localeCompare(right.month)),
    lines: lines
      .rows((assignment, key) => ({
        ...describeProject(assignment.project),
        memberId: assignment.memberId,
        memberName: assignment.memberName,
        rates: [...(usedRates.get(key)?.values() ?? [])]
          .sort((left, right) => left.rate.validFrom.localeCompare(right.rate.validFrom))
          .map(({ rate: { hourlyRate, currencyCode }, minutes }) => ({
            hourlyRate,
            currencyCode,
            minutes,
          })),
      }))
      .sort(
        (left, right) =>
          byProject(left, right) || left.memberName.localeCompare(right.memberName, "hu"),
      ),
    // Fees of a project that has since become an hourly one were still paid.
    fixedFees:
      memberIds.length > 0
        ? []
        : projects
            .entries()
            .filter(([id, project]) => project.billingType === "FIXED_FEE" || feeTallies.has(id))
            .map(([id, project, tally]) => {
              const minutes = tally.billableMinutes + tally.nonBillableMinutes;
              const paid = feeTallies.has(id) ? feeTallies.of(id, project).figures().revenue : [];
              return {
                projectId: id,
                projectName: project.name,
                projectColorToken: project.colorToken,
                fees: paid,
                minutes,
                effectiveRate: paid.length > 0 ? tally.perHour(minutes) : null,
              };
            })
            .sort(byProject),
    feesLeftOut: memberIds.length > 0 && allFees.length > 0,
    declaredRateChanges,
  };
}

class Tally {
  billableMinutes = 0;
  nonBillableMinutes = 0;
  missingRateMinutes = 0;
  private readonly cents = new Map<string, number>();

  add(cents: number, currencyCode: string) {
    this.cents.set(currencyCode, (this.cents.get(currencyCode) ?? 0) + cents);
  }

  figures(): RevenueFigures {
    const { billableMinutes, nonBillableMinutes, missingRateMinutes } = this;
    const revenue = [...this.cents]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([currencyCode, cents]) => ({ currencyCode, amount: fromCents(cents) }));
    return { billableMinutes, nonBillableMinutes, missingRateMinutes, revenue };
  }

  perHour(minutes: number): Money | null {
    const [only, second] = [...this.cents];
    if (!only || second || minutes === 0) return null;
    return { currencyCode: only[0], amount: fromCents(Math.round((only[1] * 60) / minutes)) };
  }
}

/** One tally for each person, project or month that turns up. */
class Tallies<Subject> {
  private readonly byKey = new Map<string, { subject: Subject; tally: Tally }>();

  has(key: string) {
    return this.byKey.has(key);
  }

  of(key: string, subject: Subject) {
    const known = this.byKey.get(key);
    if (known) return known.tally;
    const tally = new Tally();
    this.byKey.set(key, { subject, tally });
    return tally;
  }

  entries() {
    return [...this.byKey].map(([key, { subject, tally }]) => [key, subject, tally] as const);
  }

  rows<Row>(describe: (subject: Subject, key: string) => Row) {
    return this.entries().map(([key, subject, tally]) => ({
      ...describe(subject, key),
      ...tally.figures(),
    }));
  }
}

/** Somebody assigned to the same project a second time is still one line. */
const lineKey = ({ memberId, project }: Assignment) => `${memberId}:${project.id}`;

const describeProject = ({ id, name, colorToken, billingType }: Project) => ({
  projectId: id,
  projectName: name,
  projectColorToken: colorToken,
  billingType,
});

const byProject = (left: { projectName: string }, right: { projectName: string }) =>
  left.projectName.localeCompare(right.projectName, "hu");

const firstOfNextMonth = (month: string) => addMonthsToDay(`${month}-01`, 1);

const toCents = (amount: string) => Math.round(Number(amount) * 100);
const fromCents = (cents: number) => (cents / 100).toFixed(2);
