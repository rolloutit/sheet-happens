import { z } from "zod";

import {
  EMPLOYEE_SITUATIONS,
  isTerminationKind,
  MAX_NOTICE_DAYS,
  MAX_REASON_LENGTH,
  noticePlan,
  REASON_CATEGORIES,
  terminationProblem,
  type TerminationInput,
  type TerminationKind,
} from "@/src/lib/contracts";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";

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
  getDetailsForm,
  loadDetails,
  saveDetails,
  type ContractDetailsForm,
  type ContractDetailsInput,
} from "./details";
import { ContractError } from "./errors";
import type { ContractSubject, ContractTerms, KindRules } from "./kind";
import {
  asJson,
  auditOf,
  buildReference,
  CONTRACT_TYPES,
  insertDraft,
  kindOf,
  listVersions,
  newestFirst,
  nextVersion,
  payColumns,
  summarySelect,
  TERMINATION_TYPES,
  toDocumentSummary,
  type DocumentSummary,
} from "./records";
import { buildTerminationContent } from "./termination-content";

/** The papers that end an employment. Unlike a pay change, nothing in the app says when: the form does. */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const shared = { issuedOn: day, leaveDays: z.string().trim().max(5) };

export const terminationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("mutualTermination"),
    ...shared,
    lastDay: day,
    lastWorkingDay: day,
  }),
  z.strictObject({
    kind: z.literal("employerNotice"),
    ...shared,
    noticeFrom: day,
    noticeDays: z.number().int().min(1).max(MAX_NOTICE_DAYS),
    release: z.enum(["half", "whole"]),
    situation: z.enum(EMPLOYEE_SITUATIONS),
    reasonCategory: z.enum(REASON_CATEGORIES),
    reason: z.string().max(MAX_REASON_LENGTH),
    otherJob: z.enum(["none", "declined"]),
  }),
]) satisfies z.ZodType<TerminationInput>;

export type TerminationDocument = DocumentSummary & { kind: TerminationKind };

export type TerminationForm = {
  memberId: string;
  memberName: string;
  /** Null for somebody anonymized: what was made is kept, and nothing new can be made. */
  details: ContractDetailsForm | null;
  /** The one that is being written. `input` is null when it goes on from a finished text. */
  draft: {
    id: string;
    revision: number;
    kind: TerminationKind;
    issuedOn: string;
    lastDay: string;
    input: TerminationInput | null;
  } | null;
  /** All of them, the latest first. */
  documents: TerminationDocument[];
};

const memberSelect = {
  id: true,
  displayName: true,
  firstName: true,
  lastName: true,
  currentProfile: true,
  anonymizedAt: true,
  _count: { select: { employmentSchedules: true } },
} satisfies Prisma.MemberSelect;

type MemberRecord = Prisma.MemberGetPayload<{ select: typeof memberSelect }>;

export async function getTerminationForm(
  memberId: string,
  deps: ContractDeps = {},
): Promise<TerminationForm> {
  const tx = deps.tx ?? prisma;
  const { displayName, anonymizedAt } = await findMember(tx, memberId);
  if (!anonymizedAt) await findEmployee(tx, memberId);
  const [records, draft] = await Promise.all([
    tx.contractDocument.findMany({
      where: { memberId, type: { in: TERMINATION_TYPES } },
      orderBy: newestFirst,
      select: { ...summarySelect, type: true },
    }),
    findDraft(tx, memberId),
  ]);
  if (anonymizedAt && records.length === 0) throw new ContractError("not_found");

  return {
    memberId,
    memberName: displayName,
    details: anonymizedAt
      ? null
      : await getDetailsForm(tx, { kind: "mutualTermination", memberId }, deps),
    draft: draft && {
      id: draft.id,
      revision: draft.revision,
      kind: terminationKindOf(draft.type),
      issuedOn: toIsoDay(draft.issuedOn),
      lastDay: toIsoDay(draft.effectiveFrom),
      input: parseTermination(draft.termination),
    },
    documents: records.map((record) => ({
      ...toDocumentSummary(record),
      kind: terminationKindOf(record.type),
    })),
  };
}

/**
 * Saves what the form learnt about the two parties and writes the paper as a draft. There is one
 * draft for a person: `replaces` is the one the form was opened on, whose text is written again.
 */
export async function createTermination(
  request: {
    memberId: string;
    input: TerminationInput;
    fields: ContractDetailsInput;
    /** The admin has said that no ban on dismissal applies. An agreement needs none. */
    lawConfirmed: boolean;
    replaces: { id: string; revision: number } | null;
  },
  actor: ActorContext,
  deps: ContractDeps = {},
): Promise<{ id: string }> {
  const { memberId, input, replaces } = request;
  if (input.kind === "employerNotice" && !request.lawConfirmed) {
    throw new ContractError("law_not_confirmed");
  }

  return inTransaction(deps, async (tx) => {
    const member = await lockEmployee(tx, memberId);
    const draft = await findDraft(tx, memberId);
    // Somebody else has started, changed or finished one since the form was opened.
    if (draft?.id !== replaces?.id || draft?.revision !== replaces?.revision) {
      throw new ContractError("conflict");
    }

    const scope = { kind: input.kind, memberId } as const;
    await saveDetails(scope, request.fields, actor, { ...deps, tx });
    const details = await loadDetails(tx, scope);
    const employedSince = details["employee.employmentStart"];
    if (!employedSince) throw new ContractError("invalid_dates");
    const problem = terminationProblem(input, employedSince);
    if (problem) throw new ContractError(problem);

    const lastDay = input.kind === "employerNotice" ? noticePlan(input).lastDay : input.lastDay;
    const identity = {
      ...{ kind: input.kind, memberId, projectAssignmentId: null },
      effectiveFrom: fromIsoDay(lastDay),
    };
    const others = (await listVersions(tx, identity)).filter(({ id }) => id !== draft?.id);
    const version = nextVersion(others);
    const reference = referenceOf(member, input.kind, lastDay, version);
    const terms = termsUntil(lastDay);
    const content = buildTerminationContent(details, input);

    if (!draft) {
      return insertDraft(
        tx,
        {
          ...{ kind: input.kind, memberId, projectAssignmentId: null, terms, version, reference },
          ...{ issuedOn: input.issuedOn, content: { hu: content, en: null }, termination: input },
        },
        actor,
      );
    }

    const { count } = await tx.contractDocument.updateMany({
      where: { id: draft.id, revision: draft.revision, status: "DRAFT" },
      data: {
        ...payColumns(input.kind, { ...terms, issuedOn: input.issuedOn }),
        ...{ type: CONTRACT_TYPES[input.kind], version, reference, termination: input },
        contentHu: asJson(content),
        checkLanguage: null,
        revision: { increment: 1 },
      },
    });
    if (count === 0) throw new ContractError("conflict");
    await audit(tx, actor, {
      action: "contract_document.draft_rewritten",
      targetType: "contract_document",
      targetId: draft.id,
      after: auditOf({ ...identity, version }),
    });
    return { id: draft.id };
  });
}

/** What the editor of a draft still finds missing. */
export async function saveDetailsForLeaver(
  { memberId, fields }: { memberId: string; fields: ContractDetailsInput },
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  await inTransaction(deps, async (tx) => {
    await findEmployee(tx, memberId);
    // Both papers use the same details.
    await saveDetails({ kind: "mutualTermination", memberId }, fields, actor, { ...deps, tx });
  });
}

export const terminationRules: KindRules = {
  // The employment is under Hungarian law, and so is a dispute about how it ended.
  languages: ["hu"],
  datedByForm: true,
  findOpenDraft: findDraft,
  // A finished paper outlives the personal data of its member, and has to open while it is kept.
  read: async (tx, record) => subjectOf(await findMember(tx, record.memberId), record),
  lock: async (tx, record) => subjectOf(await lockEmployee(tx, record.memberId), record),
  // Nothing outside the form decides what is in it.
  align: (content) => content,
  copy: (content) => content,
};

/* ── private ───────────────────────────────────────────────────────────────────────────────── */

function subjectOf(
  member: MemberRecord,
  record: { type: string; effectiveFrom: Date },
): ContractSubject & { terms: ContractTerms } {
  const kind = terminationKindOf(record.type);
  return {
    memberName: member.displayName,
    projectName: null,
    assignmentId: null,
    scope: { kind, memberId: member.id },
    terms: termsUntil(toIsoDay(record.effectiveFrom)),
    buildReference: (lastDay, version) => referenceOf(member, kind, lastDay, version),
  };
}

const termsUntil = (lastDay: string): ContractTerms => ({
  fee: null,
  previousFee: null,
  effectiveFrom: lastDay,
});

function referenceOf(
  member: MemberRecord,
  kind: TerminationKind,
  lastDay: string,
  version: number,
) {
  const about = kind === "employerNotice" ? "felmondas" : "kozos-megegyezes";
  return buildReference(member, about, lastDay, version);
}

function terminationKindOf(type: string): TerminationKind {
  const kind = kindOf(type);
  if (!isTerminationKind(kind)) throw new ContractError("not_found");
  return kind;
}

/** Null for one that went on from a finished text, and for what an older form has saved. */
function parseTermination(value: unknown) {
  return terminationSchema.safeParse(value).data ?? null;
}

function findDraft(tx: ContractTx, memberId: string) {
  return tx.contractDocument.findFirst({
    where: { memberId, type: { in: TERMINATION_TYPES }, status: "DRAFT" },
    orderBy: { createdAt: "desc" },
    select: {
      ...{ id: true, revision: true, type: true, issuedOn: true, effectiveFrom: true },
      termination: true,
    },
  });
}

async function lockEmployee(tx: ContractTx, memberId: string) {
  await tx.$queryRaw`SELECT id FROM members WHERE id = ${memberId}::uuid FOR NO KEY UPDATE`;
  return findEmployee(tx, memberId);
}

async function findMember(tx: ContractTx, memberId: string) {
  const member = await tx.member.findUnique({ where: { id: memberId }, select: memberSelect });
  if (!member) throw new ContractError("not_found");
  return member;
}

/** Somebody archived, or a contractor by now, can still be missing the paper of the job they left. */
async function findEmployee(tx: ContractTx, memberId: string) {
  const member = await findMember(tx, memberId);
  // Their identifiers were deleted on purpose and must not be typed in again.
  if (member.anonymizedAt) throw new ContractError("not_found");
  if (member.currentProfile !== "EMPLOYEE" && member._count.employmentSchedules === 0) {
    throw new ContractError("not_an_employee");
  }
  return member;
}
