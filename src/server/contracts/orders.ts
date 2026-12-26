import { CONTRACT_LANGUAGES, type ContractLanguage } from "@/src/lib/contracts";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";

import { parseStoredContent } from "./content-schema";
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
import { alignFeeRow, buildOrderContent, carryOverText } from "./order-content";
import { listPayStretches, type PayStretch } from "./pay";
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

/** One pay on one project, and the paper that belongs to it. */
export type OrderStatusRow = {
  assignmentId: string;
  memberId: string;
  memberName: string;
  projectId: string;
  projectName: string;
  projectColorToken: string;
  effectiveFrom: string;
  /** What the contractor is paid an hour. */
  amount: string;
  currencyCode: string;
  /** False for a change that is still ahead. */
  isCurrent: boolean;
  /** Nobody works on it any more: one row per assignment, kept for the records. */
  ended: boolean;
  state: ContractState;
  /** The document behind the state. */
  document: ContractSummary | null;
  /** The finished order says another amount than the app does now. */
  amountDiffers: boolean;
  /** It says another earlier pay than the app does now. */
  previousDiffers: boolean;
  /** Every order of this person on this project, the latest first. */
  history: ContractSummary[];
};

export type OrderTarget = { assignmentId: string; effectiveFrom: string };

const periodSelect = {
  orderBy: { validFrom: "asc" },
  select: { id: true, validFrom: true, validTo: true, hourlyRate: true, currencyCode: true },
} as const;

const assignmentSelect = {
  id: true,
  memberId: true,
  projectId: true,
  validFrom: true,
  validTo: true,
  active: true,
  overrideRates: periodSelect,
  project: {
    select: { name: true, slug: true, colorToken: true, status: true, deletedAt: true },
  },
  member: {
    select: {
      displayName: true,
      firstName: true,
      lastName: true,
      currentProfile: true,
      anonymizedAt: true,
      deletedAt: true,
      defaultRatePeriods: periodSelect,
    },
  },
} satisfies Prisma.ProjectAssignmentSelect;

type AssignmentRecord = Prisma.ProjectAssignmentGetPayload<{ select: typeof assignmentSelect }>;

/**
 * Which contractor pay has its order, which does not: the current pay and the planned changes. Work
 * that is over is listed only where it has orders, since this list is the only way to them.
 */
export async function listOrderStatusForAdmin(
  today: string,
  deps: ContractDeps & { memberId?: string } = {},
): Promise<OrderStatusRow[]> {
  const assignments = await (deps.tx ?? prisma).projectAssignment.findMany({
    where: {
      ...(deps.memberId ? { memberId: deps.memberId } : {}),
      OR: [
        { active: true, member: { currentProfile: "CONTRACTOR" } },
        { contracts: { some: { type: CONTRACT_TYPES.order, status: { not: "VOID" } } } },
      ],
    },
    orderBy: [{ member: { displayName: "asc" } }, { project: { name: "asc" } }],
    select: {
      ...assignmentSelect,
      contracts: {
        where: { type: CONTRACT_TYPES.order },
        orderBy: newestFirst,
        select: summarySelect,
      },
    },
  });

  return assignments.flatMap((assignment) => {
    const history = assignment.contracts.map(toSummary);
    const shared = {
      assignmentId: assignment.id,
      memberId: assignment.memberId,
      memberName: assignment.member.displayName,
      projectId: assignment.projectId,
      projectName: assignment.project.name,
      projectColorToken: assignment.project.colorToken,
      history,
    };

    const rows = (isOngoing(assignment, today) ? stretchesOf(assignment) : [])
      .filter((stretch) => !stretch.to || stretch.to > today)
      .map((stretch): OrderStatusRow => {
        const document = documentFrom(history, stretch.from);
        return {
          ...shared,
          effectiveFrom: stretch.from,
          amount: stretch.amount,
          currencyCode: stretch.currencyCode,
          isCurrent: stretch.from <= today,
          ended: false,
          state: stateOf(document),
          document,
          ...differencesFrom(document, stretch),
        };
      });
    if (rows.length > 0) return rows;

    const document = lastDocument(history);
    if (!document) return [];
    const { effectiveFrom, amount, currencyCode } = document;
    return [
      {
        ...{ ...shared, effectiveFrom, amount, currencyCode, document },
        ...{
          isCurrent: true,
          ended: true,
          state: stateOf(document),
          amountDiffers: false,
          previousDiffers: false,
        },
      },
    ];
  });
}

function isOngoing({ active, validTo, member, project }: AssignmentRecord, today: string) {
  return (
    active &&
    (!validTo || toIsoDay(validTo) >= today) &&
    member.currentProfile === "CONTRACTOR" &&
    !member.deletedAt &&
    !project.deletedAt &&
    project.status !== "ARCHIVED"
  );
}

/**
 * Starts the order of one pay, or gives back the one that is already there: a second click must not
 * make a second document.
 */
export async function createOrder(
  target: OrderTarget & { today: string },
  actor: ActorContext,
  deps: ContractDeps = {},
): Promise<{ id: string }> {
  return inTransaction(deps, async (tx) => {
    const { assignment, stretch } = await lockOrderTarget(tx, target);
    const { memberId, projectId } = assignment;
    const existing = await listVersions(tx, {
      ...{ kind: "order", memberId, projectAssignmentId: assignment.id },
      effectiveFrom: fromIsoDay(stretch.from),
    });
    const open = bestDocument(existing);
    if (open) return { id: open.id };

    const earlier = await tx.contractDocument.findFirst({
      where: {
        type: CONTRACT_TYPES.order,
        memberId,
        projectAssignment: { projectId },
        status: { not: "VOID" },
        downloadedAt: { not: null },
      },
      orderBy: newestFirst,
      select: { contentHu: true, contentEn: true },
    });
    const version = nextVersion(existing);
    const reference = orderReference(assignment, stretch.from, version);
    const details = await loadDetails(tx, { kind: "order", memberId, projectId });
    const contentIn = (language: ContractLanguage) => {
      const fresh = buildOrderContent({
        ...{ language, details, reference },
        replacesEarlierPay: stretch.previous !== null,
      });
      const last = parseStoredContent(
        (language === "hu" ? earlier?.contentHu : earlier?.contentEn) ?? null,
      );
      return last ? carryOverText(fresh, last) : fresh;
    };

    return insertDraft(
      tx,
      {
        ...{ kind: "order", memberId, projectAssignmentId: assignment.id },
        ...{ terms: termsOf(stretch), version, reference, issuedOn: target.today },
        content: { hu: contentIn("hu"), en: contentIn("en") },
      },
      actor,
    );
  });
}

/** What the form needs to ask before an order of this assignment can be made. */
export async function getDetailsForAssignment(assignmentId: string, deps: ContractDeps = {}) {
  const tx = deps.tx ?? prisma;
  return getDetailsForm(tx, await findDetailsScope(tx, assignmentId), deps);
}

export async function saveDetailsForAssignment(
  input: { assignmentId: string; fields: ContractDetailsInput },
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  await inTransaction(deps, async (tx) => {
    const scope = await findDetailsScope(tx, input.assignmentId);
    await saveDetails(scope, input.fields, actor, { ...deps, tx });
  });
}

/** The assignment and its pay from the given day, with the person locked against a parallel change. */
export async function lockOrderTarget(tx: ContractTx, target: OrderTarget) {
  const { memberId } = await findAssignment(tx, target.assignmentId);
  await tx.$queryRaw`SELECT id FROM members WHERE id = ${memberId}::uuid FOR NO KEY UPDATE`;
  const assignment = await findAssignment(tx, target.assignmentId);
  if (assignment.member.anonymizedAt) throw new ContractError("not_found");
  if (assignment.member.currentProfile !== "CONTRACTOR") {
    throw new ContractError("not_a_contractor");
  }
  const stretch = findStretch(assignment, target.effectiveFrom);
  if (!stretch) throw new ContractError("no_pay");
  return { assignment, stretch };
}

export function orderReference(
  { member, project }: Pick<AssignmentRecord, "member" | "project">,
  effectiveFrom: string,
  version: number,
) {
  return buildReference(member, project.slug, effectiveFrom, version);
}

export const orderRules: KindRules = {
  languages: CONTRACT_LANGUAGES,
  read: async (tx, record) => {
    const assignment = await findAssignment(tx, assignmentOf(record));
    return subjectOf(assignment, findStretch(assignment, toIsoDay(record.effectiveFrom)));
  },
  lock: async (tx, record) => {
    const { assignment, stretch } = await lockOrderTarget(tx, {
      assignmentId: assignmentOf(record),
      effectiveFrom: toIsoDay(record.effectiveFrom),
    });
    return { ...subjectOf(assignment, stretch), terms: termsOf(stretch) };
  },
  align: (content, { values, ...input }) =>
    alignFeeRow(content, { ...input, replacesEarlierPay: values.previousFee !== null }),
  copy: (content, { values, ...input }) => {
    const build = { ...input, replacesEarlierPay: values.previousFee !== null };
    // The title has the reference in it, and that is the new version's own.
    const title = buildOrderContent(build).blocks.find((block) => block.type === "title")!;
    return alignFeeRow(
      {
        ...content,
        blocks: content.blocks.map((block) => (block.type === "title" ? title : block)),
      },
      build,
    );
  },
};

/* ── private ───────────────────────────────────────────────────────────────────────────────── */

function subjectOf(assignment: AssignmentRecord, stretch: PayStretch | null): ContractSubject {
  const { memberId, projectId } = assignment;
  return {
    memberName: assignment.member.displayName,
    projectName: assignment.project.name,
    assignmentId: assignment.id,
    scope: { kind: "order", memberId, projectId },
    terms: stretch && termsOf(stretch),
    buildReference: (effectiveFrom, version) => orderReference(assignment, effectiveFrom, version),
  };
}

function assignmentOf({ projectAssignmentId }: { projectAssignmentId: string | null }) {
  if (!projectAssignmentId) throw new ContractError("not_found");
  return projectAssignmentId;
}

async function findDetailsScope(tx: ContractTx, assignmentId: string) {
  const { memberId, projectId, member } = await findAssignment(tx, assignmentId);
  // Their business data was deleted on purpose and must not be typed in again.
  if (member.anonymizedAt) throw new ContractError("not_found");
  return { kind: "order", memberId, projectId } as const;
}

async function findAssignment(tx: ContractTx, assignmentId: string) {
  const assignment = await tx.projectAssignment.findUnique({
    where: { id: assignmentId },
    select: assignmentSelect,
  });
  if (!assignment) throw new ContractError("not_found");
  return assignment;
}

function stretchesOf(assignment: AssignmentRecord): PayStretch[] {
  const periods = (records: AssignmentRecord["overrideRates"]) =>
    records.map((record) => ({
      id: record.id,
      validFrom: toIsoDay(record.validFrom),
      validTo: record.validTo ? toIsoDay(record.validTo) : null,
      amount: record.hourlyRate.toString(),
      currencyCode: record.currencyCode,
    }));

  return listPayStretches({
    assignedFrom: toIsoDay(assignment.validFrom),
    assignedTo: assignment.validTo ? toIsoDay(assignment.validTo) : null,
    overridePeriods: periods(assignment.overrideRates),
    defaultPeriods: periods(assignment.member.defaultRatePeriods),
  });
}

function findStretch(assignment: AssignmentRecord, effectiveFrom: string) {
  return stretchesOf(assignment).find((stretch) => stretch.from === effectiveFrom) ?? null;
}
