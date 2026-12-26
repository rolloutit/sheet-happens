import {
  isTerminationKind,
  TERMINATION_KINDS,
  type ContractContent,
  type ContractKind,
  type ContractValues,
  type TerminationInput,
} from "@/src/lib/contracts";
import type { Prisma } from "@/src/server/db/generated/client";
import type { ContractDocumentStatus } from "@/src/server/db/generated/enums";

import { audit, fromIsoDay, toIsoDay, type ActorContext, type ContractTx } from "./db";
import { ContractError } from "./errors";
import type { ContractTerms } from "./kind";
import { samePay, type Pay, type PayStretch } from "./pay";

/** The rows of `contract_documents`, and what is the same for every kind of document. */

export const CONTRACT_TYPES = {
  order: "SUBCONTRACTOR_ORDER",
  amendment: "EMPLOYMENT_AMENDMENT",
  mutualTermination: "EMPLOYMENT_TERMINATION_AGREEMENT",
  employerNotice: "EMPLOYMENT_TERMINATION_NOTICE",
} as const satisfies Record<ContractKind, string>;

export const TERMINATION_TYPES = TERMINATION_KINDS.map((kind) => CONTRACT_TYPES[kind]);

/** What every document has, whether it is about a pay or not. */
export type DocumentSummary = {
  id: string;
  status: ContractDocumentStatus;
  version: number;
  effectiveFrom: string;
  /** Made here, so it has a text to open; false for a document that was only uploaded. */
  hasText: boolean;
  hasSignedFile: boolean;
};

export type ContractSummary = DocumentSummary & {
  /** An hourly rate on an order, a gross monthly salary on an amendment. */
  amount: string;
  currencyCode: string;
  /** The pay it says it replaces. */
  previous: Pay | null;
};

export type ContractState = "missing" | "draft" | "unsigned" | "signed";

export const summarySelect = {
  id: true,
  status: true,
  version: true,
  effectiveFrom: true,
  hourlyRate: true,
  baseSalary: true,
  currencyCode: true,
  previousHourlyRate: true,
  previousBaseSalary: true,
  previousCurrencyCode: true,
  downloadedAt: true,
  signedDocumentId: true,
} satisfies Prisma.ContractDocumentSelect;

/** The latest first, as every list of documents shows them. */
export const newestFirst = [
  { effectiveFrom: "desc" },
  { version: "desc" },
] satisfies Prisma.ContractDocumentOrderByWithRelationInput[];

export async function findContract(tx: ContractTx, documentId: string) {
  const record = await tx.contractDocument.findFirst({
    where: { id: documentId, type: { in: Object.values(CONTRACT_TYPES) } },
  });
  if (!record) throw new ContractError("not_found");
  return { ...record, kind: kindOf(record.type) };
}

export function kindOf(type: string) {
  const kind = (Object.keys(CONTRACT_TYPES) as ContractKind[]).find(
    (each) => CONTRACT_TYPES[each] === type,
  );
  if (!kind) throw new ContractError("not_found");
  return kind;
}

export type ContractRecord = Awaited<ReturnType<typeof findContract>>;

/** Whose document it is and for which day. Its versions share these. */
export type ContractIdentity = {
  kind: ContractKind;
  memberId: string;
  projectAssignmentId: string | null;
  effectiveFrom: Date;
};

const versionsOf = ({ kind, memberId, projectAssignmentId, effectiveFrom }: ContractIdentity) => ({
  type: CONTRACT_TYPES[kind],
  memberId,
  projectAssignmentId,
  effectiveFrom,
});

export async function listVersions(tx: ContractTx, identity: ContractIdentity) {
  const records = await tx.contractDocument.findMany({
    where: versionsOf(identity),
    select: summarySelect,
  });
  return records.map(toDocumentSummary);
}

/**
 * What a finished or signed document takes the place of: its other versions. An employment ends only
 * once, so there it is every other paper that would end it, on whatever day and in whatever way.
 */
export async function voidUnsignedVersions(
  tx: ContractTx,
  record: ContractIdentity & { id: string },
) {
  await tx.contractDocument.updateMany({
    where: {
      ...(isTerminationKind(record.kind)
        ? { memberId: record.memberId, type: { in: TERMINATION_TYPES } }
        : versionsOf(record)),
      status: "DOWNLOADED",
      id: { not: record.id },
    },
    data: { status: "VOID" },
  });
}

export function nextVersion(existing: readonly { version: number }[]) {
  return Math.max(0, ...existing.map(({ version }) => version)) + 1;
}

export type NewContract = {
  kind: ContractKind;
  memberId: string;
  projectAssignmentId: string | null;
  terms: ContractTerms;
  issuedOn: string;
  version: number;
  reference: string;
  /** Null for a document made elsewhere, of which only the signed copy is kept. */
  content: { hu: ContractContent; en: ContractContent | null } | null;
  termination?: TerminationInput | null;
};

export function insertContract(tx: ContractTx, input: NewContract, actor: ActorContext) {
  const { kind, memberId, projectAssignmentId, version, reference, content, termination } = input;
  return tx.contractDocument.create({
    data: {
      type: CONTRACT_TYPES[kind],
      memberId,
      projectAssignmentId,
      version,
      reference,
      ...payColumns(kind, { ...input.terms, issuedOn: input.issuedOn }),
      ...(content ? { contentHu: asJson(content.hu) } : {}),
      ...(content?.en ? { contentEn: asJson(content.en) } : {}),
      ...(termination ? { termination } : {}),
      createdByMemberId: actor.actorMemberId,
    },
    select: { id: true },
  });
}

export async function insertDraft(tx: ContractTx, input: NewContract, actor: ActorContext) {
  const created = await insertContract(tx, input, actor);
  await audit(tx, actor, {
    action: "contract_document.created",
    targetType: "contract_document",
    targetId: created.id,
    after: auditOf({ ...input, effectiveFrom: fromIsoDay(input.terms.effectiveFrom) }),
  });
  return created;
}

/** The amounts are in the pay history already; the name and the text stay out of the log. */
export function auditOf(record: {
  kind: ContractKind;
  memberId: string;
  projectAssignmentId: string | null;
  version: number;
  effectiveFrom: Date;
}) {
  return {
    ...(record.projectAssignmentId
      ? { projectAssignmentId: record.projectAssignmentId }
      : { memberId: record.memberId }),
    effectiveFrom: toIsoDay(record.effectiveFrom),
    version: record.version,
  };
}

/** The amounts and dates as they were when the row was last written. */
export function storedValues(record: ContractRecord): ContractValues {
  return {
    fee: payOf(record),
    previousFee: previousPayOf(record),
    effectiveFrom: toIsoDay(record.effectiveFrom),
    issuedOn: toIsoDay(record.issuedOn),
  };
}

export function payColumns(kind: ContractKind, values: ContractValues) {
  const amount = values.fee?.amount ?? null;
  const previous = values.previousFee?.amount ?? null;
  return {
    ...(kind === "order"
      ? { hourlyRate: amount, previousHourlyRate: previous }
      : { baseSalary: amount, previousBaseSalary: previous }),
    currencyCode: values.fee?.currencyCode ?? null,
    previousCurrencyCode: values.previousFee?.currencyCode ?? null,
    effectiveFrom: fromIsoDay(values.effectiveFrom),
    issuedOn: fromIsoDay(values.issuedOn),
  };
}

type SummaryRecord = Prisma.ContractDocumentGetPayload<{ select: typeof summarySelect }>;

export function toDocumentSummary(record: SummaryRecord): DocumentSummary {
  return {
    id: record.id,
    status: record.status,
    version: record.version,
    effectiveFrom: toIsoDay(record.effectiveFrom),
    hasText: record.status === "DRAFT" || record.downloadedAt !== null,
    hasSignedFile: record.signedDocumentId !== null,
  };
}

/** For an order or an amendment, which the database does not let exist without a pay. */
export function toSummary(record: SummaryRecord): ContractSummary {
  const pay = payOf(record);
  if (!pay) throw new Error("A contract document about a pay has none.");
  return { ...toDocumentSummary(record), ...pay, previous: previousPayOf(record) };
}

/** At most one of the two is filled in, which the database checks. */
function payOf(
  record: Pick<ContractRecord, "hourlyRate" | "baseSalary" | "currencyCode">,
): Pay | null {
  const amount = record.hourlyRate ?? record.baseSalary;
  return amount && record.currencyCode
    ? { amount: amount.toString(), currencyCode: record.currencyCode }
    : null;
}

function previousPayOf(
  record: Pick<
    ContractRecord,
    "previousHourlyRate" | "previousBaseSalary" | "previousCurrencyCode"
  >,
): Pay | null {
  const amount = record.previousHourlyRate ?? record.previousBaseSalary;
  return amount && record.previousCurrencyCode
    ? { amount: amount.toString(), currencyCode: record.previousCurrencyCode }
    : null;
}

/** What a finished document says that the app no longer does. A draft follows the pay by itself. */
export function differencesFrom(document: ContractSummary | null, stretch: PayStretch) {
  if (!document || document.status === "DRAFT") {
    return { amountDiffers: false, previousDiffers: false };
  }
  const { previous } = document;
  return {
    amountDiffers: !samePay(document, stretch),
    // Of one made elsewhere the app was only told the new pay and its first day.
    previousDiffers:
      document.hasText &&
      (previous && stretch.previous
        ? !samePay(previous, stretch.previous)
        : previous !== stretch.previous),
  };
}

const STATUS_ORDER = ["SIGNED", "DOWNLOADED", "DRAFT"] as const;

/** The one that counts among the versions of a document: signed before finished before draft. */
export function bestDocument<Summary extends DocumentSummary>(documents: readonly Summary[]) {
  for (const status of STATUS_ORDER) {
    const [latest] = documents
      .filter((document) => document.status === status)
      .sort((left, right) => right.version - left.version);
    if (latest) return latest;
  }
  return null;
}

/** The document that counts for the pay that starts on a day. */
export function documentFrom(history: readonly ContractSummary[], effectiveFrom: string) {
  return bestDocument(history.filter((document) => document.effectiveFrom === effectiveFrom));
}

/** For somebody whose work is over: the last document that ever counted. */
export function lastDocument(history: readonly ContractSummary[]) {
  const latest = history.find((document) => document.status !== "VOID");
  return latest ? (documentFrom(history, latest.effectiveFrom) ?? latest) : null;
}

export function stateOf(document: ContractSummary | null): ContractState {
  if (!document) return "missing";
  if (document.status === "SIGNED") return "signed";
  return document.status === "DOWNLOADED" ? "unsigned" : "draft";
}

/** `KOVACS-A-ATLAS-20270201`: short enough to say on the phone, and readable in a file list. */
export function buildReference(
  member: { firstName: string; lastName: string },
  about: string,
  effectiveFrom: string,
  version: number,
) {
  const parts = [
    member.lastName,
    member.firstName.slice(0, 1),
    about,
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

export function asJson(content: ContractContent) {
  return content as unknown as Prisma.InputJsonValue;
}
