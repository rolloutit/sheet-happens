import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { listSalaryPeriods, type SalaryPeriod } from "@/src/server/salaries";

import { buildAmendmentContent } from "./amendment-content";
import {
  fromIsoDay,
  inTransaction,
  toIsoDay,
  type ActorContext,
  type ContractDeps,
  type ContractTx,
} from "./db";
import { getDetailsForm, loadDetails, saveDetails, type ContractDetailsInput } from "./details";
import { ContractError } from "./errors";
import { termsOf, type ContractSubject, type KindRules } from "./kind";
import { listPayStretches, type Pay, type PayStretch } from "./pay";
import {
  bestDocument,
  buildReference,
  CONTRACT_TYPES,
  differencesFrom,
  documentFrom,
  insertDraft,
  lastDocument,
  listVersions,
  newestFirst,
  nextVersion,
  stateOf,
  summarySelect,
  toSummary,
  type ContractState,
  type ContractSummary,
} from "./records";

/** One salary of one employee, and the amendment that belongs to it. */
export type AmendmentStatusRow = {
  memberId: string;
  memberName: string;
  /** Gross, a month. Null when nobody has entered one. */
  salary: Pay | null;
  effectiveFrom: string | null;
  /** False for a change that is still ahead. */
  isCurrent: boolean;
  /** No longer an employee here: one row, kept for the records. */
  ended: boolean;
  state:
    | ContractState
    /** Nobody has entered a salary yet. */
    | "unknown"
    /** The first salary the app knows: it replaces nothing, so there is nothing to amend. */
    | "original";
  document: ContractSummary | null;
  /** The finished amendment says another amount than the app does now. */
  amountDiffers: boolean;
  /** It says another earlier pay than the app does now. */
  previousDiffers: boolean;
  /** Every amendment of this person, the latest first. */
  history: ContractSummary[];
  /** Every salary on record, the oldest first. */
  periods: SalaryPeriod[];
};

export type AmendmentTarget = { memberId: string; effectiveFrom: string };

const memberSelect = {
  id: true,
  displayName: true,
  firstName: true,
  lastName: true,
  currentProfile: true,
  deletedAt: true,
  anonymizedAt: true,
} satisfies Prisma.MemberSelect;

type MemberRecord = Prisma.MemberGetPayload<{ select: typeof memberSelect }>;

/** What each employee earns now and next, and whether the change has its signed amendment. */
export async function listAmendmentStatusForAdmin(
  today: string,
  deps: ContractDeps & { memberId?: string } = {},
): Promise<AmendmentStatusRow[]> {
  const tx = deps.tx ?? prisma;
  const members = await tx.member.findMany({
    where: {
      ...(deps.memberId ? { id: deps.memberId } : {}),
      OR: [
        { currentProfile: "EMPLOYEE", deletedAt: null, anonymizedAt: null },
        {
          contractDocuments: {
            some: { type: CONTRACT_TYPES.amendment, status: { not: "VOID" } },
          },
        },
      ],
    },
    orderBy: { displayName: "asc" },
    select: {
      ...memberSelect,
      contractDocuments: {
        where: { type: CONTRACT_TYPES.amendment },
        orderBy: newestFirst,
        select: summarySelect,
      },
    },
  });
  const salaries = await listSalaryPeriods(
    tx,
    members.map(({ id }) => id),
  );

  return members.flatMap((member): AmendmentStatusRow[] => {
    const history = member.contractDocuments.map(toSummary);
    const periods = salaries.get(member.id) ?? [];
    const shared = { memberId: member.id, memberName: member.displayName, history, periods };

    if (!isEmployee(member)) {
      const document = lastDocument(history);
      if (!document) return [];
      const { effectiveFrom, amount, currencyCode } = document;
      return [
        {
          ...{ ...shared, effectiveFrom, salary: { amount, currencyCode }, document },
          ...{
            isCurrent: true,
            ended: true,
            state: stateOf(document),
            amountDiffers: false,
            previousDiffers: false,
          },
        },
      ];
    }

    const rows = stretchesOf(periods)
      .filter((stretch) => !stretch.to || stretch.to > today)
      .map((stretch): AmendmentStatusRow => {
        const document = documentFrom(history, stretch.from);
        return {
          ...shared,
          salary: { amount: stretch.amount, currencyCode: stretch.currencyCode },
          effectiveFrom: stretch.from,
          isCurrent: stretch.from <= today,
          ended: false,
          state: !document && !stretch.previous ? "original" : stateOf(document),
          document,
          ...differencesFrom(document, stretch),
        };
      });
    if (rows.length > 0) return rows;
    return [
      {
        ...{ ...shared, salary: null, effectiveFrom: null, document: null },
        ...{
          isCurrent: true,
          ended: false,
          state: "unknown",
          amountDiffers: false,
          previousDiffers: false,
        },
      },
    ];
  });
}

/** Starts the amendment of one salary change, or gives back the one that is already there. */
export async function createAmendment(
  target: AmendmentTarget & { today: string },
  actor: ActorContext,
  deps: ContractDeps = {},
): Promise<{ id: string }> {
  return inTransaction(deps, async (tx) => {
    const { member, stretch } = await lockAmendmentTarget(tx, target);
    const memberId = member.id;
    const existing = await listVersions(tx, {
      ...{ kind: "amendment", memberId, projectAssignmentId: null },
      effectiveFrom: fromIsoDay(stretch.from),
    });
    const open = bestDocument(existing);
    if (open) return { id: open.id };

    const version = nextVersion(existing);
    const details = await loadDetails(tx, { kind: "amendment", memberId });
    return insertDraft(
      tx,
      {
        ...{ kind: "amendment", memberId, projectAssignmentId: null },
        ...{ terms: termsOf(stretch), version, issuedOn: target.today },
        reference: amendmentReference(member, stretch.from, version),
        content: { hu: buildAmendmentContent(details), en: null },
      },
      actor,
    );
  });
}

export async function getDetailsForEmployee(memberId: string, deps: ContractDeps = {}) {
  const tx = deps.tx ?? prisma;
  return getDetailsForm(tx, await findDetailsScope(tx, memberId), deps);
}

export async function saveDetailsForEmployee(
  input: { memberId: string; fields: ContractDetailsInput },
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  await inTransaction(deps, async (tx) => {
    const scope = await findDetailsScope(tx, input.memberId);
    await saveDetails(scope, input.fields, actor, { ...deps, tx });
  });
}

/** The employee and the salary change of that day, with the person locked against a parallel one. */
export async function lockAmendmentTarget(tx: ContractTx, target: AmendmentTarget) {
  await tx.$queryRaw`SELECT id FROM members WHERE id = ${target.memberId}::uuid FOR NO KEY UPDATE`;
  const member = await findMember(tx, target.memberId);
  if (member.anonymizedAt) throw new ContractError("not_found");
  if (member.currentProfile !== "EMPLOYEE") throw new ContractError("not_an_employee");
  const stretch = await findChange(tx, target.memberId, target.effectiveFrom);
  if (!stretch) throw new ContractError("no_salary_change");
  return { member, stretch };
}

export function amendmentReference(
  member: Pick<MemberRecord, "firstName" | "lastName">,
  effectiveFrom: string,
  version: number,
) {
  return buildReference(member, "munkaszerzodes", effectiveFrom, version);
}

export const amendmentRules: KindRules = {
  // The contract it amends is Hungarian, and so is the law it is under.
  languages: ["hu"],
  read: async (tx, record) => {
    const member = await findMember(tx, record.memberId);
    return subjectOf(member, await findChange(tx, member.id, toIsoDay(record.effectiveFrom)));
  },
  lock: async (tx, record) => {
    const { member, stretch } = await lockAmendmentTarget(tx, {
      memberId: record.memberId,
      effectiveFrom: toIsoDay(record.effectiveFrom),
    });
    return { ...subjectOf(member, stretch), terms: termsOf(stretch) };
  },
  // Both salaries are always in it, so a change of either only changes the linked values.
  align: (content) => content,
  copy: (content) => content,
};

/* ── private ───────────────────────────────────────────────────────────────────────────────── */

function isEmployee({ currentProfile, deletedAt, anonymizedAt }: MemberRecord) {
  return currentProfile === "EMPLOYEE" && !deletedAt && !anonymizedAt;
}

function subjectOf(member: MemberRecord, stretch: PayStretch | null): ContractSubject {
  return {
    memberName: member.displayName,
    projectName: null,
    assignmentId: null,
    scope: { kind: "amendment", memberId: member.id },
    terms: stretch && termsOf(stretch),
    buildReference: (effectiveFrom, version) => amendmentReference(member, effectiveFrom, version),
  };
}

async function findDetailsScope(tx: ContractTx, memberId: string) {
  const member = await findMember(tx, memberId);
  // Their identifiers were deleted on purpose and must not be typed in again.
  if (member.anonymizedAt) throw new ContractError("not_found");
  if (member.currentProfile !== "EMPLOYEE") throw new ContractError("not_an_employee");
  return { kind: "amendment", memberId } as const;
}

async function findMember(tx: ContractTx, memberId: string) {
  const member = await tx.member.findUnique({ where: { id: memberId }, select: memberSelect });
  if (!member) throw new ContractError("not_found");
  return member;
}

/** The first salary on record changes nothing, so it is not one. */
async function findChange(tx: ContractTx, memberId: string, effectiveFrom: string) {
  const periods = (await listSalaryPeriods(tx, [memberId])).get(memberId) ?? [];
  return (
    stretchesOf(periods).find((stretch) => stretch.from === effectiveFrom && stretch.previous) ??
    null
  );
}

function stretchesOf(periods: SalaryPeriod[]): PayStretch[] {
  const [first] = periods;
  if (!first) return [];
  return listPayStretches({
    assignedFrom: first.validFrom,
    assignedTo: null,
    overridePeriods: [],
    defaultPeriods: periods,
  });
}
