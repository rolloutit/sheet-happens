import type {
  ContractContent,
  ContractLanguage,
  ContractValues,
  OrderDetails,
} from "@/src/lib/contracts";
import { fillGaps, listGaps, projectTermsOf, type OrderFieldKey } from "@/src/lib/contracts";
import { isDateValue } from "@/src/lib/date-values";
import { prisma } from "@/src/server/db/client";
import type { ContractDocumentStatus } from "@/src/server/db/generated/enums";
import type { Prisma } from "@/src/server/db/generated/client";

import { parseEditedContent, parseStoredContent } from "./content-schema";
import {
  audit,
  fromIsoDay,
  inTransaction,
  toIsoDay,
  type ActorContext,
  type ContractDeps,
  type ContractTx,
} from "./db";
import {
  getOrderDetailsForm,
  loadOrderDetails,
  saveOrderDetails,
  type OrderDetailsForm,
} from "./details";
import { ContractError } from "./errors";
import { alignFeeRow, buildOrderContent, carryOverText } from "./order-content";
import { listPayStretches, samePay, type Pay, type PayStretch } from "./pay";

export type OrderDocumentSummary = {
  id: string;
  status: ContractDocumentStatus;
  version: number;
  effectiveFrom: string;
  hourlyRate: string;
  currencyCode: string;
  /** Made here, so it has a text to open; false for an order that was only uploaded. */
  hasText: boolean;
  hasSignedFile: boolean;
};

/** One pay on one project, and the paper that belongs to it. */
export type OrderStatusRow = {
  assignmentId: string;
  memberId: string;
  memberName: string;
  projectId: string;
  projectName: string;
  projectColorToken: string;
  effectiveFrom: string;
  hourlyRate: string;
  currencyCode: string;
  /** False for a change that is still ahead. */
  isCurrent: boolean;
  /** Nobody works on it any more: one row per assignment, kept for the records. */
  ended: boolean;
  state: "missing" | "draft" | "unsigned" | "signed";
  /** The document behind the state. */
  document: OrderDocumentSummary | null;
  /** The finished order says another amount than the app does now. */
  amountDiffers: boolean;
  /** Every order of this person on this project, the latest first. */
  history: OrderDocumentSummary[];
};

export type OrderForEditing = {
  id: string;
  status: ContractDocumentStatus;
  version: number;
  reference: string;
  memberId: string;
  memberName: string;
  projectName: string;
  assignmentId: string;
  values: ContractValues;
  content: Record<ContractLanguage, ContractContent>;
  checkLanguage: ContractLanguage | null;
  revision: number;
  /** The pay this draft was made for is gone or starts on another day. */
  stale: boolean;
  form: OrderDetailsForm;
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

const summarySelect = {
  id: true,
  status: true,
  version: true,
  effectiveFrom: true,
  hourlyRate: true,
  currencyCode: true,
  downloadedAt: true,
  signedDocumentId: true,
} satisfies Prisma.ContractDocumentSelect;

type SummaryRecord = Prisma.ContractDocumentGetPayload<{ select: typeof summarySelect }>;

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
        { contracts: { some: { type: "SUBCONTRACTOR_ORDER", status: { not: "VOID" } } } },
      ],
    },
    orderBy: [{ member: { displayName: "asc" } }, { project: { name: "asc" } }],
    select: {
      ...assignmentSelect,
      contracts: {
        where: { type: "SUBCONTRACTOR_ORDER" },
        orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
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
        const document = bestDocument(
          history.filter((candidate) => candidate.effectiveFrom === stretch.from),
        );
        return {
          ...shared,
          effectiveFrom: stretch.from,
          hourlyRate: stretch.hourlyRate,
          currencyCode: stretch.currencyCode,
          isCurrent: stretch.from <= today,
          ended: false,
          state: stateOf(document),
          document,
          amountDiffers:
            document !== null && document.status !== "DRAFT" && !samePay(document, stretch),
        };
      });
    if (rows.length > 0) return rows;

    const latest = history.find((document) => document.status !== "VOID");
    if (!latest) return [];
    const document = bestDocument(
      history.filter((candidate) => candidate.effectiveFrom === latest.effectiveFrom),
    );
    const { effectiveFrom, hourlyRate, currencyCode } = document ?? latest;
    return [
      {
        ...{ ...shared, effectiveFrom, hourlyRate, currencyCode, document },
        ...{ isCurrent: true, ended: true, state: stateOf(document), amountDiffers: false },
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
    const { assignment, stretch } = await lockTarget(tx, target);
    const existing = await tx.contractDocument.findMany({
      where: { projectAssignmentId: assignment.id, effectiveFrom: fromIsoDay(stretch.from) },
      select: summarySelect,
    });
    const open = bestDocument(existing.map(toSummary));
    if (open) return { id: open.id };

    const earlier = await tx.contractDocument.findFirst({
      where: {
        type: "SUBCONTRACTOR_ORDER",
        memberId: assignment.memberId,
        projectAssignment: { projectId: assignment.projectId },
        status: { not: "VOID" },
        downloadedAt: { not: null },
      },
      orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
      select: { contentHu: true, contentEn: true },
    });
    return insertDraft(tx, actor, {
      assignment,
      stretch,
      today: target.today,
      version: nextVersion(existing),
      earlier: earlier && {
        hu: parseStoredContent(earlier.contentHu),
        en: parseStoredContent(earlier.contentEn),
      },
      copyWhole: false,
    });
  });
}

/** An edit of a finished order: its text goes on in a new version, the finished one stays as it was. */
export async function createNextVersion(
  input: { documentId: string; today: string },
  actor: ActorContext,
  deps: ContractDeps = {},
): Promise<{ id: string }> {
  return inTransaction(deps, async (tx) => {
    const source = await findOrder(tx, input.documentId);
    if (source.status !== "DOWNLOADED" && source.status !== "SIGNED") {
      throw new ContractError("wrong_status");
    }
    const { assignment, stretch } = await lockTarget(tx, {
      assignmentId: source.projectAssignmentId,
      effectiveFrom: toIsoDay(source.effectiveFrom),
    });
    const versions = await tx.contractDocument.findMany({
      where: { projectAssignmentId: assignment.id, effectiveFrom: source.effectiveFrom },
      select: summarySelect,
    });
    const draft = versions.find((version) => version.status === "DRAFT");
    if (draft) return { id: draft.id };

    return insertDraft(tx, actor, {
      assignment,
      stretch,
      today: input.today,
      version: nextVersion(versions),
      earlier: {
        hu: parseStoredContent(source.contentHu),
        en: parseStoredContent(source.contentEn),
      },
      copyWhole: true,
    });
  });
}

export async function getOrderForEditing(
  documentId: string,
  deps: ContractDeps = {},
): Promise<OrderForEditing> {
  const tx = deps.tx ?? prisma;
  const order = await findOrder(tx, documentId);
  if (!order.contentHu || !order.contentEn) throw new ContractError("not_found");
  const assignment = await findAssignment(tx, order.projectAssignmentId);
  const live = await liveDraft(tx, order, assignment);

  return {
    id: order.id,
    status: order.status,
    version: order.version,
    reference: order.reference,
    memberId: order.memberId,
    memberName: assignment.member.displayName,
    projectName: assignment.project.name,
    assignmentId: assignment.id,
    values: live.values,
    content: live.content,
    checkLanguage: toLanguage(order.checkLanguage),
    revision: order.revision,
    stale: live.stale,
    form: await getOrderDetailsForm(tx, assignment),
  };
}

export type OrderEdit = {
  documentId: string;
  /** The revision the editor started from. */
  revision: number;
  content: Record<ContractLanguage, unknown>;
  issuedOn: string;
  checkLanguage: ContractLanguage | null;
};

/** Autosave. Not audited one by one: a draft says nothing to anybody yet. */
export async function saveOrderDraft(
  edit: OrderEdit,
  deps: ContractDeps = {},
): Promise<{ revision: number }> {
  if (!isDateValue(edit.issuedOn)) throw new ContractError("invalid_date");

  return inTransaction(deps, async (tx) => {
    const order = await findOrder(tx, edit.documentId);
    if (order.status !== "DRAFT") throw new ContractError("not_a_draft");
    const assignment = await findAssignment(tx, order.projectAssignmentId);
    const { values } = await liveDraft(tx, order, assignment);
    const replaces = values.previousFee !== null;

    const saved = await tx.contractDocument.updateMany({
      where: { id: order.id, revision: edit.revision, status: "DRAFT" },
      data: {
        contentHu: asJson(parseEditedContent(edit.content.hu, replaces)),
        contentEn: asJson(parseEditedContent(edit.content.en, replaces)),
        issuedOn: fromIsoDay(edit.issuedOn),
        checkLanguage: edit.checkLanguage,
        revision: { increment: 1 },
      },
    });
    if (saved.count === 0) throw new ContractError("conflict");
    return { revision: edit.revision + 1 };
  });
}

/**
 * Closes the text before the first download. From here on the amounts are the ones printed, whatever
 * happens to the rates, and an earlier unsigned version of the same order is void.
 */
export async function finishOrder(
  input: { documentId: string; revision: number },
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  await inTransaction(deps, async (tx) => {
    const order = await findOrder(tx, input.documentId);
    if (order.status !== "DRAFT") throw new ContractError("not_a_draft");
    const { assignment } = await lockTarget(tx, {
      assignmentId: order.projectAssignmentId,
      effectiveFrom: toIsoDay(order.effectiveFrom),
    });
    const { content, values } = await liveDraft(tx, order, assignment);
    if (listGaps(content.hu).length > 0 || listGaps(content.en).length > 0) {
      throw new ContractError("gaps_left");
    }

    const finished = await tx.contractDocument.updateMany({
      where: { id: order.id, revision: input.revision, status: "DRAFT" },
      data: {
        ...payColumns(values),
        contentHu: asJson(content.hu),
        contentEn: asJson(content.en),
        status: "DOWNLOADED",
        downloadedAt: deps.now ?? new Date(),
        revision: { increment: 1 },
      },
    });
    if (finished.count === 0) throw new ContractError("conflict");
    await voidUnsignedVersions(tx, order);
    await audit(tx, actor, {
      action: "contract_document.finished",
      targetType: "contract_document",
      targetId: order.id,
      after: auditOf(order),
    });
  });
}

/** Removes a draft for good, or marks an unsigned finished order as void. */
export async function withdrawOrder(
  documentId: string,
  actor: ActorContext,
  deps: ContractDeps = {},
): Promise<{ removed: boolean }> {
  return inTransaction(deps, async (tx) => {
    const order = await findOrder(tx, documentId);
    if (order.status !== "DRAFT" && order.status !== "DOWNLOADED") {
      throw new ContractError("wrong_status");
    }
    const removed = order.status === "DRAFT";
    // Only as it was read: a signed copy may have been filed since.
    const unchanged = { id: order.id, status: order.status };
    const { count } = removed
      ? await tx.contractDocument.deleteMany({ where: unchanged })
      : await tx.contractDocument.updateMany({ where: unchanged, data: { status: "VOID" } });
    if (count === 0) throw new ContractError("wrong_status");

    await audit(tx, actor, {
      action: removed ? "contract_document.draft_deleted" : "contract_document.voided",
      targetType: "contract_document",
      targetId: order.id,
      before: auditOf(order),
    });
    return { removed };
  });
}

/** What the form needs to ask before an order of this assignment can be made. */
export async function getDetailsForAssignment(assignmentId: string, deps: ContractDeps = {}) {
  const tx = deps.tx ?? prisma;
  return getOrderDetailsForm(tx, await findDetailsScope(tx, assignmentId));
}

export async function saveDetailsForAssignment(
  input: { assignmentId: string; fields: Partial<Record<OrderFieldKey, string>> },
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  await inTransaction(deps, async (tx) => {
    const scope = await findDetailsScope(tx, input.assignmentId);
    await saveOrderDetails({ ...scope, fields: input.fields }, actor, { ...deps, tx });
  });
}

/** "Keep for next time": the project's part of this text becomes what its next orders start from. */
export async function keepProjectTerms(
  documentId: string,
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  await inTransaction(deps, async (tx) => {
    const { assignmentId, content } = await getOrderForEditing(documentId, { ...deps, tx });
    await saveDetailsForAssignment(
      {
        assignmentId,
        fields: { ...projectTermsOf(content.en, "en"), ...projectTermsOf(content.hu, "hu") },
      },
      actor,
      { ...deps, tx },
    );
  });
}

/* ── shared with the signed copies ─────────────────────────────────────────────────────────── */

export async function findOrder(tx: ContractTx, documentId: string) {
  const order = await tx.contractDocument.findFirst({
    where: { id: documentId, type: "SUBCONTRACTOR_ORDER" },
  });
  if (!order?.projectAssignmentId) throw new ContractError("not_found");
  return { ...order, projectAssignmentId: order.projectAssignmentId };
}

export type OrderRecord = Awaited<ReturnType<typeof findOrder>>;

/** The assignment and its pay from the given day, with the person locked against a parallel change. */
export async function lockTarget(tx: ContractTx, target: OrderTarget) {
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

export async function voidUnsignedVersions(
  tx: ContractTx,
  order: { id: string; projectAssignmentId: string; effectiveFrom: Date },
) {
  await tx.contractDocument.updateMany({
    where: {
      projectAssignmentId: order.projectAssignmentId,
      effectiveFrom: order.effectiveFrom,
      status: "DOWNLOADED",
      id: { not: order.id },
    },
    data: { status: "VOID" },
  });
}

export function nextVersion(existing: readonly { version: number }[]) {
  return Math.max(0, ...existing.map(({ version }) => version)) + 1;
}

/** The amounts are in the rate history already; the name and the text stay out of the log. */
export function auditOf(order: {
  version: number;
  effectiveFrom: Date;
  projectAssignmentId: string;
}) {
  return {
    projectAssignmentId: order.projectAssignmentId,
    effectiveFrom: toIsoDay(order.effectiveFrom),
    version: order.version,
  };
}

/** `KOVACS-A-ATLAS-20270201`: short enough to say on the phone, and readable in a file list. */
export function buildReference(
  assignment: Pick<AssignmentRecord, "member" | "project">,
  effectiveFrom: string,
  version: number,
) {
  const { firstName, lastName } = assignment.member;
  const parts = [
    lastName,
    firstName.slice(0, 1),
    assignment.project.slug,
    effectiveFrom.replaceAll("-", ""),
  ]
    .map((part) =>
      part
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .replace(/[^A-Za-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .toUpperCase(),
    )
    .filter(Boolean);
  return `${parts.join("-")}${version > 1 ? `-V${version}` : ""}`;
}

/* ── private ───────────────────────────────────────────────────────────────────────────────── */

async function findDetailsScope(tx: ContractTx, assignmentId: string) {
  const { memberId, projectId, member } = await findAssignment(tx, assignmentId);
  // Their business data was deleted on purpose and must not be typed in again.
  if (member.anonymizedAt) throw new ContractError("not_found");
  return { memberId, projectId };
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
      hourlyRate: record.hourlyRate.toString(),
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

async function insertDraft(
  tx: ContractTx,
  actor: ActorContext,
  input: {
    assignment: AssignmentRecord;
    stretch: PayStretch;
    today: string;
    version: number;
    earlier: Record<ContractLanguage, ContractContent | null> | null;
    /** The next version of the same order keeps every word; another order keeps the project's only. */
    copyWhole: boolean;
  },
) {
  const { assignment, stretch, version } = input;
  const details = await loadOrderDetails(tx, assignment);
  const reference = buildReference(assignment, stretch.from, version);
  const replacesEarlierPay = stretch.previous !== null;
  const contentIn = (language: ContractLanguage) => {
    const build = { language, details, reference, replacesEarlierPay };
    const fresh = buildOrderContent(build);
    const earlier = input.earlier?.[language];
    if (!earlier) return fresh;
    if (!input.copyWhole) return carryOverText(fresh, earlier);
    const title = fresh.blocks.find((block) => block.type === "title")!;
    return alignFeeRow(
      {
        ...earlier,
        blocks: earlier.blocks.map((block) => (block.type === "title" ? title : block)),
      },
      build,
    );
  };

  const created = await tx.contractDocument.create({
    data: {
      type: "SUBCONTRACTOR_ORDER",
      memberId: assignment.memberId,
      projectAssignmentId: assignment.id,
      version,
      reference,
      ...payColumns(valuesOf(stretch, input.today)),
      contentHu: asJson(contentIn("hu")),
      contentEn: asJson(contentIn("en")),
      createdByMemberId: actor.actorMemberId,
    },
    select: { id: true, version: true, effectiveFrom: true },
  });
  await audit(tx, actor, {
    action: "contract_document.created",
    targetType: "contract_document",
    targetId: created.id,
    after: auditOf({ ...created, projectAssignmentId: assignment.id }),
  });
  return { id: created.id };
}

/**
 * A draft as it stands today: with the pay the app has now and the details given since. A finished
 * order is returned exactly as it was closed.
 */
async function liveDraft(tx: ContractTx, order: OrderRecord, assignment: AssignmentRecord) {
  const content = {
    hu: parseStoredContent(order.contentHu)!,
    en: parseStoredContent(order.contentEn)!,
  };
  const stored = storedValues(order);
  if (order.status !== "DRAFT") return { content, values: stored, stale: false };

  const stretch = findStretch(assignment, stored.effectiveFrom);
  const values = stretch ? valuesOf(stretch, stored.issuedOn) : stored;
  const details = await loadOrderDetails(tx, assignment);

  return {
    content: {
      hu: refresh(content.hu, "hu", details, order.reference, values),
      en: refresh(content.en, "en", details, order.reference, values),
    },
    values,
    stale: !stretch,
  };
}

function refresh(
  content: ContractContent,
  language: ContractLanguage,
  details: OrderDetails,
  reference: string,
  values: ContractValues,
) {
  const replacesEarlierPay = values.previousFee !== null;
  return fillGaps(
    alignFeeRow(content, { language, details, reference, replacesEarlierPay }),
    details,
    language,
  );
}

const money = (pay: Pay) => ({ amount: pay.hourlyRate, currencyCode: pay.currencyCode });

function valuesOf(stretch: PayStretch, issuedOn: string): ContractValues {
  return {
    fee: money(stretch),
    previousFee: stretch.previous && money(stretch.previous),
    effectiveFrom: stretch.from,
    issuedOn,
  };
}

export function storedValues(
  order: Pick<
    OrderRecord,
    | "hourlyRate"
    | "currencyCode"
    | "previousHourlyRate"
    | "previousCurrencyCode"
    | "effectiveFrom"
    | "issuedOn"
  >,
): ContractValues {
  return {
    fee: { amount: order.hourlyRate.toString(), currencyCode: order.currencyCode },
    previousFee:
      order.previousHourlyRate && order.previousCurrencyCode
        ? { amount: order.previousHourlyRate.toString(), currencyCode: order.previousCurrencyCode }
        : null,
    effectiveFrom: toIsoDay(order.effectiveFrom),
    issuedOn: toIsoDay(order.issuedOn),
  };
}

export function payColumns(values: ContractValues) {
  return {
    hourlyRate: values.fee.amount,
    currencyCode: values.fee.currencyCode,
    previousHourlyRate: values.previousFee?.amount ?? null,
    previousCurrencyCode: values.previousFee?.currencyCode ?? null,
    effectiveFrom: fromIsoDay(values.effectiveFrom),
    issuedOn: fromIsoDay(values.issuedOn),
  };
}

function toSummary(record: SummaryRecord): OrderDocumentSummary {
  return {
    id: record.id,
    status: record.status,
    version: record.version,
    effectiveFrom: toIsoDay(record.effectiveFrom),
    hourlyRate: record.hourlyRate.toString(),
    currencyCode: record.currencyCode,
    hasText: record.status === "DRAFT" || record.downloadedAt !== null,
    hasSignedFile: record.signedDocumentId !== null,
  };
}

const STATUS_ORDER = ["SIGNED", "DOWNLOADED", "DRAFT"] as const;

/** The one that counts among the versions of an order: signed before finished before draft. */
function bestDocument(documents: readonly OrderDocumentSummary[]) {
  for (const status of STATUS_ORDER) {
    const [latest] = documents
      .filter((document) => document.status === status)
      .sort((left, right) => right.version - left.version);
    if (latest) return latest;
  }
  return null;
}

function stateOf(document: OrderDocumentSummary | null): OrderStatusRow["state"] {
  if (!document) return "missing";
  if (document.status === "SIGNED") return "signed";
  return document.status === "DOWNLOADED" ? "unsigned" : "draft";
}

function toLanguage(value: string | null): ContractLanguage | null {
  return value === "hu" || value === "en" ? value : null;
}

function asJson(content: ContractContent) {
  return content as unknown as Prisma.InputJsonValue;
}
