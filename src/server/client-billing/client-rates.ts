import {
  findNextPeriod,
  findPeriodOn,
  findPredecessor,
  planPeriodChange,
} from "@/src/lib/rate-periods";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";

import { ClientBillingError } from "./errors";
import { listUncoveredMinutes } from "./missing-rates";
import {
  addMonthsToDay,
  memberName,
  parseAmount,
  parseCurrency,
  parseDay,
  toIsoDay,
  type ActorContext,
  type ClientBillingTx,
} from "./values";

/** A rate nobody has touched for this long is worth a question to the client. */
export const STALE_CLIENT_RATE_MONTHS = 12;

export type ProjectBillingType = "HOURLY" | "FIXED_FEE";

export type ClientRatePeriodRow = {
  id: string;
  validFrom: string;
  validTo: string | null;
  hourlyRate: string;
  currencyCode: string;
  note: string | null;
  createdAt: string;
  createdByName: string;
};

export type ClientRateState =
  | "set"
  /** An hourly project, and nothing says what the hour is worth. */
  | "missing"
  /** A fixed-fee project needs no hourly rate. */
  | "covered_by_fee";

export type ClientRateRow = {
  assignmentId: string;
  memberId: string;
  memberName: string;
  memberProfile: "CONTRACTOR" | "EMPLOYEE";
  projectId: string;
  projectName: string;
  projectColorToken: string;
  billingType: ProjectBillingType;
  /** Set when the person no longer works on the project but still has recent billable time there. */
  endedOn: string | null;
  state: ClientRateState;
  current: ClientRatePeriodRow | null;
  next: ClientRatePeriodRow | null;
  /** Billable minutes in the period looked at that no rate covers. */
  uncoveredMinutes: number;
  /** No change for a year, and none planned. */
  stale: boolean;
  /** Newest first. */
  periods: ClientRatePeriodRow[];
  /** The rate from the person's earlier assignment to the same project, offered when this has none. */
  previous: { hourlyRate: string; currencyCode: string } | null;
};

export type SetClientRateInput = {
  projectAssignmentId: string;
  validFrom: string;
  hourlyRate: string;
  currencyCode: string;
  note?: string | null;
};

const periodSelect = {
  id: true,
  validFrom: true,
  validTo: true,
  hourlyRate: true,
  currencyCode: true,
  note: true,
  createdAt: true,
  createdBy: { select: { displayName: true, firstName: true, lastName: true, email: true } },
} satisfies Prisma.ClientRatePeriodSelect;

type PeriodRecord = Prisma.ClientRatePeriodGetPayload<{ select: typeof periodSelect }>;

export function mapClientRatePeriod(period: PeriodRecord): ClientRatePeriodRow {
  return {
    id: period.id,
    validFrom: toIsoDay(period.validFrom),
    validTo: period.validTo ? toIsoDay(period.validTo) : null,
    hourlyRate: period.hourlyRate.toString(),
    currencyCode: period.currencyCode,
    note: period.note,
    createdAt: period.createdAt.toISOString(),
    createdByName: memberName(period.createdBy),
  };
}

/**
 * Every client-side project someone works on, and those left recently enough to still be billed. The
 * second kind includes archived people and projects: their last hours need a price too. "Recently" is
 * since the start of last month, or since the first of `since` (`YYYY-MM`) when that is earlier.
 */
export async function listClientRatesForAdmin(
  today: string,
  { since }: { since?: string | null } = {},
  deps: { db?: Pick<typeof prisma, "projectAssignment" | "timeEntry"> } = {},
): Promise<ClientRateRow[]> {
  const db = deps.db ?? prisma;
  const todayDate = parseDay(today);
  const lastMonthStart = addMonthsToDay(`${today.slice(0, 7)}-01`, -1);
  const from = since && `${since}-01` < lastMonthStart ? `${since}-01` : lastMonthStart;
  const relevant = await db.projectAssignment.findMany({
    where: {
      project: { isInternal: false },
      OR: [
        {
          active: true,
          member: { deletedAt: null },
          project: { deletedAt: null, status: "ACTIVE" },
          OR: [{ validTo: null }, { validTo: { gte: todayDate } }],
        },
        {
          timeEntries: {
            some: { deletedAt: null, billable: true, localDate: { gte: parseDay(from) } },
          },
        },
      ],
    },
    orderBy: [{ project: { name: "asc" } }, { member: { displayName: "asc" } }, { id: "asc" }],
    select: {
      id: true,
      memberId: true,
      projectId: true,
      active: true,
      validFrom: true,
      validTo: true,
      member: {
        select: {
          displayName: true,
          firstName: true,
          lastName: true,
          email: true,
          currentProfile: true,
          deletedAt: true,
        },
      },
      project: { select: { name: true, colorToken: true, billingType: true, deletedAt: true } },
      clientRates: { orderBy: { validFrom: "desc" }, select: periodSelect },
    },
  });

  const uncovered = await listUncoveredMinutes({ from, to: today }, { db });
  const withoutRates = relevant.filter((assignment) => assignment.clientRates.length === 0);
  const earlier = withoutRates.length
    ? await db.projectAssignment.findMany({
        where: {
          OR: withoutRates.map(({ memberId, projectId }) => ({ memberId, projectId })),
          clientRates: { some: {} },
        },
        select: {
          id: true,
          memberId: true,
          projectId: true,
          clientRates: {
            orderBy: { validFrom: "desc" },
            take: 1,
            select: { validFrom: true, hourlyRate: true, currencyCode: true },
          },
        },
      })
    : [];

  return relevant.map((assignment) => {
    const validFrom = toIsoDay(assignment.validFrom);
    const validTo = assignment.validTo ? toIsoDay(assignment.validTo) : null;
    const ended =
      !assignment.active ||
      (validTo !== null && validTo < today) ||
      Boolean(assignment.member.deletedAt || assignment.project.deletedAt);
    const periods = assignment.clientRates.map(mapClientRatePeriod);
    // An assignment that has not begun is judged on its first day, one that is over on its last.
    const day = today < validFrom ? validFrom : validTo && validTo < today ? validTo : today;
    const current = findPeriodOn(periods, day);
    const next = findNextPeriod(periods, day);
    const previous = earlier
      .filter(
        (candidate) =>
          candidate.memberId === assignment.memberId &&
          candidate.projectId === assignment.projectId &&
          candidate.id !== assignment.id,
      )
      .flatMap((candidate) => candidate.clientRates)
      .sort((left, right) => right.validFrom.getTime() - left.validFrom.getTime())[0];

    return {
      assignmentId: assignment.id,
      memberId: assignment.memberId,
      memberName: memberName(assignment.member),
      memberProfile: assignment.member.currentProfile,
      projectId: assignment.projectId,
      projectName: assignment.project.name,
      projectColorToken: assignment.project.colorToken,
      billingType: assignment.project.billingType,
      endedOn: ended ? (validTo ?? today) : null,
      state: current
        ? "set"
        : assignment.project.billingType === "FIXED_FEE"
          ? "covered_by_fee"
          : "missing",
      current,
      next,
      uncoveredMinutes: uncovered.get(assignment.id) ?? 0,
      stale: Boolean(
        current &&
        !next &&
        !ended &&
        current.validFrom <= addMonthsToDay(today, -STALE_CLIENT_RATE_MONTHS),
      ),
      periods,
      previous: previous
        ? { hourlyRate: previous.hourlyRate.toString(), currencyCode: previous.currencyCode }
        : null,
    };
  });
}

/** What the client last paid for this person on this project, to offer when they are assigned again. */
export async function getLastClientRate(
  input: { memberId: string; projectId: string },
  deps: { db?: Pick<typeof prisma, "clientRatePeriod"> } = {},
) {
  const db = deps.db ?? prisma;
  const last = await db.clientRatePeriod.findFirst({
    where: { projectAssignment: { memberId: input.memberId, projectId: input.projectId } },
    orderBy: { validFrom: "desc" },
    select: { hourlyRate: true, currencyCode: true },
  });

  return last ? { hourlyRate: last.hourlyRate.toString(), currencyCode: last.currencyCode } : null;
}

/**
 * Sets what the client pays from a day on. An archived person or project still takes one, since
 * their last hours may be billed after they are gone. Runs inside the caller's transaction, because
 * the pay change saves the internal rate in the same step.
 */
export async function setClientRate(
  tx: ClientBillingTx,
  input: SetClientRateInput,
  actor: ActorContext,
) {
  const validFrom = parseDay(input.validFrom);
  const hourlyRate = parseAmount(input.hourlyRate);
  const currencyCode = parseCurrency(input.currencyCode);
  const note = input.note?.trim() || null;

  await lockAssignment(tx, input.projectAssignmentId);
  const assignment = await tx.projectAssignment.findUnique({
    where: { id: input.projectAssignmentId },
    select: {
      memberId: true,
      projectId: true,
      project: { select: { isInternal: true } },
      member: { select: { anonymizedAt: true } },
      clientRates: { orderBy: { validFrom: "asc" }, select: periodSelect },
    },
  });

  if (!assignment || assignment.member.anonymizedAt) throw new ClientBillingError("not_found");
  if (assignment.project.isInternal) throw new ClientBillingError("internal_project");

  const periods = assignment.clientRates.map(mapClientRatePeriod);
  const covering = findPeriodOn(periods, input.validFrom);

  if (
    covering &&
    covering.currencyCode === currencyCode &&
    Number(covering.hourlyRate) === Number(hourlyRate)
  ) {
    throw new ClientBillingError("client_unchanged");
  }

  const change = planPeriodChange(periods, input.validFrom);
  const audit = {
    actorMemberId: actor.actorMemberId,
    targetType: "client_rate_period",
    ...actor.requestMetadata,
  };
  const about = {
    projectAssignmentId: input.projectAssignmentId,
    memberId: assignment.memberId,
    projectId: assignment.projectId,
  };

  if (change.kind === "update") {
    await tx.clientRatePeriod.update({
      where: { id: change.periodId },
      data: { hourlyRate, currencyCode, note },
    });
    await tx.auditLog.create({
      data: {
        ...audit,
        action: "client_rate.updated",
        targetId: change.periodId,
        before: { ...about, ...auditPeriod(covering!) },
        after: { ...about, ...auditPeriod({ ...covering!, hourlyRate, currencyCode, note }) },
      },
    });
    return { ratePeriodId: change.periodId };
  }

  if (change.closePeriodId) {
    await tx.clientRatePeriod.update({
      where: { id: change.closePeriodId },
      data: { validTo: validFrom },
    });
  }

  const created = await tx.clientRatePeriod.create({
    data: {
      projectAssignmentId: input.projectAssignmentId,
      validFrom,
      validTo: change.validTo ? parseDay(change.validTo) : null,
      hourlyRate,
      currencyCode,
      note,
      createdByMemberId: actor.actorMemberId,
    },
    select: { id: true },
  });

  await tx.auditLog.create({
    data: {
      ...audit,
      action: "client_rate.created",
      targetId: created.id,
      ...(covering ? { before: { ...about, ...auditPeriod(covering) } } : {}),
      after: {
        ...about,
        ...auditPeriod({
          validFrom: input.validFrom,
          validTo: change.validTo,
          hourlyRate,
          currencyCode,
          note,
        }),
      },
    },
  });

  return { ratePeriodId: created.id };
}

/** Takes a mistyped or cancelled change back out; the rate before it runs on in its place. */
export async function removeClientRatePeriod(
  ratePeriodId: string,
  actor: ActorContext,
  deps: { db?: Pick<typeof prisma, "$transaction"> } = {},
) {
  const db = deps.db ?? prisma;

  return db.$transaction(async (tx) => {
    const target = await tx.clientRatePeriod.findUnique({
      where: { id: ratePeriodId },
      select: { projectAssignmentId: true },
    });
    if (!target) throw new ClientBillingError("not_found");

    await lockAssignment(tx, target.projectAssignmentId);
    const periods = (
      await tx.clientRatePeriod.findMany({
        where: { projectAssignmentId: target.projectAssignmentId },
        select: periodSelect,
      })
    ).map(mapClientRatePeriod);
    const removed = periods.find((period) => period.id === ratePeriodId);
    // Someone else removed it while this one waited for the lock.
    if (!removed) throw new ClientBillingError("not_found");

    await tx.clientRatePeriod.delete({ where: { id: removed.id } });
    const predecessor = findPredecessor(periods, removed);
    if (predecessor) {
      await tx.clientRatePeriod.update({
        where: { id: predecessor.id },
        data: { validTo: removed.validTo ? parseDay(removed.validTo) : null },
      });
    }

    await tx.auditLog.create({
      data: {
        actorMemberId: actor.actorMemberId,
        action: "client_rate.deleted",
        targetType: "client_rate_period",
        targetId: removed.id,
        before: { projectAssignmentId: target.projectAssignmentId, ...auditPeriod(removed) },
        ...actor.requestMetadata,
      },
    });
  });
}

/** Two admins changing the same history at once would otherwise both split the same period. */
async function lockAssignment(tx: ClientBillingTx, assignmentId: string) {
  await tx.$queryRaw`SELECT id FROM project_assignments WHERE id = ${assignmentId}::uuid FOR NO KEY UPDATE`;
}

function auditPeriod(
  period: Pick<
    ClientRatePeriodRow,
    "validFrom" | "validTo" | "hourlyRate" | "currencyCode" | "note"
  >,
) {
  return {
    validFrom: period.validFrom,
    validTo: period.validTo,
    hourlyRate: period.hourlyRate,
    currencyCode: period.currencyCode,
    note: period.note,
  };
}
