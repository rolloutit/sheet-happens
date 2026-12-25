import { findNextPeriod, findPeriodOn, type DatedPeriod } from "@/src/lib/rate-periods";
import { prisma } from "@/src/server/db/client";
import {
  createAssignmentOverrideRate,
  createMemberDefaultRate,
  replaceAssignmentOverrideRateFromDate,
  replaceMemberDefaultRateFromDate,
} from "@/src/server/rates";
import {
  getSalaryHistory,
  setBaseSalary,
  type SalaryChange,
  type SalaryPeriod,
} from "@/src/server/salaries";

import { setClientRate, type ProjectBillingType } from "./client-rates";
import { ClientBillingError } from "./errors";
import {
  memberName,
  parseCurrency,
  parseDay,
  toIsoDay,
  type ActorContext,
  type ClientBillingTx,
} from "./values";

export type PayPeriod = DatedPeriod & { hourlyRate: string; currencyCode: string };

export type PayChangeProject = {
  assignmentId: string;
  projectId: string;
  projectName: string;
  isInternal: boolean;
  billingType: ProjectBillingType;
  /** The person or the project is archived: only what the client pays can still change. */
  archived: boolean;
  /** First day on the project: where a client rate that was never entered has to start. */
  assignedFrom: string;
  /** The contractor's own rate on this project. Empty: the default rate applies. */
  overridePeriods: PayPeriod[];
  clientPeriods: PayPeriod[];
  /** The rate from the person's earlier assignment to the same project. */
  previousClientRate: { hourlyRate: string; currencyCode: string } | null;
};

/** Everything the "Change pay" dialog shows about one person. Admin only. */
export type PayChangeContext = {
  memberId: string;
  memberName: string;
  memberProfile: "CONTRACTOR" | "EMPLOYEE";
  defaultCurrencyCode: string;
  today: string;
  /** Nothing is paid by default to someone who has left, so the dialog offers their projects only. */
  memberArchived: boolean;
  defaultPeriods: PayPeriod[];
  /** The base salary, for an employee who still works here. */
  salary: { periods: SalaryPeriod[]; employedSince: string | null } | null;
  projects: PayChangeProject[];
};

export type RateChange = { validFrom: string; hourlyRate: string; currencyCode: string };

export type ChangePayInput = {
  memberId: string;
  /** Null changes the person's default rate; a project assignment changes that project only. */
  projectAssignmentId: string | null;
  internal: RateChange | null;
  client: RateChange | null;
  /** An employee's gross monthly base salary. It belongs to the person, whatever the project. */
  salary?: SalaryChange | null;
  note?: string | null;
};

const periodSelect = {
  orderBy: { validFrom: "asc" },
  select: { id: true, validFrom: true, validTo: true, hourlyRate: true, currencyCode: true },
} as const;

type PeriodRecord = {
  id: string;
  validFrom: Date;
  validTo: Date | null;
  hourlyRate: { toString(): string };
  currencyCode: string;
};

export async function getPayChangeContext(
  input: { memberId: string; today: string; assignmentId?: string },
  deps: { db?: Pick<typeof prisma, "member"> } = {},
): Promise<PayChangeContext> {
  const db = deps.db ?? prisma;
  const member = await db.member.findUnique({
    where: { id: input.memberId },
    select: {
      displayName: true,
      firstName: true,
      lastName: true,
      email: true,
      currentProfile: true,
      defaultCurrencyCode: true,
      deletedAt: true,
      anonymizedAt: true,
      defaultRatePeriods: periodSelect,
      // Ended ones too: they are where the last client rate on a project comes from.
      projectAssignments: {
        orderBy: { project: { name: "asc" } },
        select: {
          id: true,
          projectId: true,
          active: true,
          validFrom: true,
          validTo: true,
          project: {
            select: {
              name: true,
              isInternal: true,
              billingType: true,
              status: true,
              deletedAt: true,
            },
          },
          overrideRates: periodSelect,
          clientRates: periodSelect,
        },
      },
    },
  });
  if (!member || member.anonymizedAt) throw new ClientBillingError("not_found");

  const isCurrent = (assignment: (typeof member.projectAssignments)[number]) =>
    assignment.active &&
    !assignment.project.deletedAt &&
    assignment.project.status !== "ARCHIVED" &&
    (!assignment.validTo || toIsoDay(assignment.validTo) >= input.today);
  const memberArchived = Boolean(member.deletedAt);
  const offered = member.projectAssignments.filter(
    (assignment) => assignment.id === input.assignmentId || isCurrent(assignment),
  );
  if (memberArchived && offered.length === 0) throw new ClientBillingError("not_found");

  return {
    memberId: input.memberId,
    memberName: memberName(member),
    memberProfile: member.currentProfile,
    defaultCurrencyCode: member.defaultCurrencyCode,
    today: input.today,
    memberArchived,
    defaultPeriods: member.defaultRatePeriods.map(mapPeriod),
    salary:
      member.currentProfile === "EMPLOYEE" && !memberArchived
        ? await getSalaryHistory(input.memberId, { db })
        : null,
    projects: offered.map((assignment) => {
      const previous = member.projectAssignments
        .filter((other) => other.id !== assignment.id && other.projectId === assignment.projectId)
        .flatMap((other) => other.clientRates)
        .sort((left, right) => right.validFrom.getTime() - left.validFrom.getTime())[0];

      return {
        assignmentId: assignment.id,
        projectId: assignment.projectId,
        projectName: assignment.project.name,
        isInternal: assignment.project.isInternal,
        billingType: assignment.project.billingType,
        archived: memberArchived || Boolean(assignment.project.deletedAt),
        assignedFrom: toIsoDay(assignment.validFrom),
        overridePeriods: assignment.overrideRates.map(mapPeriod),
        clientPeriods: assignment.clientRates.map(mapPeriod),
        previousClientRate: previous
          ? { hourlyRate: previous.hourlyRate.toString(), currencyCode: previous.currencyCode }
          : null,
      };
    }),
  };
}

/**
 * The internal rate, the client rate and an employee's base salary in one step: all that was given is
 * saved or nothing is. They may start on different days, since a client rarely agrees to the date
 * the person got.
 */
export async function changePay(
  input: ChangePayInput,
  actor: ActorContext,
  deps: { db?: Pick<typeof prisma, "$transaction">; now?: () => Date } = {},
) {
  const db = deps.db ?? prisma;
  if (!input.internal && !input.client && !input.salary) {
    throw new ClientBillingError("nothing_to_change");
  }
  // What the client pays is agreed per project; there is no such thing as a default client rate.
  if (input.client && !input.projectAssignmentId) throw new ClientBillingError("scope_mismatch");

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM members WHERE id = ${input.memberId}::uuid FOR NO KEY UPDATE`;

    if (input.projectAssignmentId) {
      const assignment = await tx.projectAssignment.findUnique({
        where: { id: input.projectAssignmentId },
        select: { memberId: true },
      });
      if (!assignment) throw new ClientBillingError("not_found");
      if (assignment.memberId !== input.memberId) throw new ClientBillingError("scope_mismatch");
    }

    if (input.salary) {
      const { memberId, note } = input;
      await setBaseSalary(tx, { ...input.salary, memberId, note }, actor);
    }

    if (input.internal) await changeInternalRate(tx, input, input.internal, actor, deps.now);

    if (input.client && input.projectAssignmentId) {
      await setClientRate(
        tx,
        { ...input.client, projectAssignmentId: input.projectAssignmentId, note: input.note },
        actor,
      );
    }
  });
}

/** Leaves every rule to the rates module and only picks which of its two operations applies. */
async function changeInternalRate(
  tx: ClientBillingTx,
  input: ChangePayInput,
  change: RateChange,
  actor: ActorContext,
  now?: () => Date,
) {
  const { memberId, projectAssignmentId } = input;
  const records = projectAssignmentId
    ? await tx.assignmentRatePeriod.findMany({ where: { projectAssignmentId }, ...periodSelect })
    : await tx.memberDefaultRatePeriod.findMany({ where: { memberId }, ...periodSelect });
  const periods = records.map(mapPeriod);
  const covering = findPeriodOn(periods, change.validFrom);
  const next = findNextPeriod(periods, change.validFrom);
  const validFrom = parseDay(change.validFrom);

  if (
    covering &&
    covering.currencyCode === parseCurrency(change.currencyCode) &&
    Number(covering.hourlyRate) === Number(change.hourlyRate)
  ) {
    throw new ClientBillingError("internal_unchanged");
  }

  const rate = {
    validFrom,
    hourlyRate: change.hourlyRate,
    currencyCode: change.currencyCode,
    note: input.note,
    ...actor,
  };
  // The rates functions open their own transaction; here they join the one already open.
  const db = {
    $transaction: <T>(work: (inner: ClientBillingTx) => Promise<T>) => work(tx),
  } as unknown as RatesDb;

  if (covering) {
    if (projectAssignmentId) {
      const target = { projectAssignmentId, ratePeriodId: covering.id };
      await replaceAssignmentOverrideRateFromDate({ ...rate, ...target }, { db });
    } else {
      await replaceMemberDefaultRateFromDate(
        { ...rate, memberId, ratePeriodId: covering.id },
        { db },
      );
    }
    return;
  }

  const validTo = next ? parseDay(next.validFrom) : null;

  if (projectAssignmentId) {
    // Until now the default rate applied here, so the rates module has no period to protect.
    const submitted = await tx.timesheetSnapshotLine.count({
      where: {
        projectAssignmentId,
        localDate: { gte: validFrom, ...(validTo ? { lt: validTo } : {}) },
      },
    });
    if (submitted > 0) throw new ClientBillingError("submitted_month");

    await createAssignmentOverrideRate({ ...rate, projectAssignmentId, validTo }, { db, now });
  } else {
    await createMemberDefaultRate({ ...rate, memberId, validTo }, { db, now });
  }
}

type RatesDb = NonNullable<NonNullable<Parameters<typeof createMemberDefaultRate>[1]>["db"]>;

function mapPeriod(period: PeriodRecord): PayPeriod {
  return {
    id: period.id,
    validFrom: toIsoDay(period.validFrom),
    validTo: period.validTo ? toIsoDay(period.validTo) : null,
    hourlyRate: period.hourlyRate.toString(),
    currencyCode: period.currencyCode,
  };
}
