import {
  fillGaps,
  listGaps,
  projectTermsOf,
  type ContractContent,
  type ContractKind,
  type ContractLanguage,
  type ContractValues,
} from "@/src/lib/contracts";
import { isDateValue } from "@/src/lib/date-values";
import { prisma } from "@/src/server/db/client";
import { Prisma } from "@/src/server/db/generated/client";
import type { ContractDocumentStatus } from "@/src/server/db/generated/enums";

import { amendmentRules } from "./amendments";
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
import { getDetailsForm, loadDetails, saveDetails, type ContractDetailsForm } from "./details";
import { ContractError } from "./errors";
import type { ContractSubject, KindRules } from "./kind";
import { orderRules } from "./orders";
import {
  asJson,
  auditOf,
  findContract,
  insertDraft,
  listVersions,
  nextVersion,
  payColumns,
  storedValues,
  voidUnsignedVersions,
  type ContractRecord,
} from "./records";
import { terminationRules } from "./terminations";

/** The life of a document, whatever its kind: draft, finished, signed or void. */

const RULES: Record<ContractKind, KindRules> = {
  order: orderRules,
  amendment: amendmentRules,
  mutualTermination: terminationRules,
  employerNotice: terminationRules,
};

export function rulesOf(kind: ContractKind) {
  return RULES[kind];
}

/** One text per language of the document: an amendment has no English one. */
export type ContractTexts = Partial<Record<ContractLanguage, ContractContent>>;

export type ContractForEditing = {
  id: string;
  kind: ContractKind;
  status: ContractDocumentStatus;
  version: number;
  reference: string;
  memberId: string;
  memberName: string;
  projectName: string | null;
  assignmentId: string | null;
  languages: readonly ContractLanguage[];
  values: ContractValues;
  content: ContractTexts;
  checkLanguage: ContractLanguage | null;
  revision: number;
  /** The pay this draft was made for is gone or starts on another day. */
  stale: boolean;
  form: ContractDetailsForm;
};

export async function getContractForEditing(
  documentId: string,
  deps: ContractDeps = {},
): Promise<ContractForEditing> {
  const tx = deps.tx ?? prisma;
  const record = await findContract(tx, documentId);
  if (!record.contentHu) throw new ContractError("not_found");
  const rules = rulesOf(record.kind);
  const subject = await rules.read(tx, record);
  const live = await liveDraft(tx, record, subject);

  return {
    id: record.id,
    kind: record.kind,
    status: record.status,
    version: record.version,
    reference: record.reference,
    memberId: record.memberId,
    memberName: subject.memberName,
    projectName: subject.projectName,
    assignmentId: subject.assignmentId,
    languages: rules.languages,
    values: live.values,
    content: live.content,
    checkLanguage: toLanguage(record.checkLanguage),
    revision: record.revision,
    stale: live.stale,
    form: await getDetailsForm(tx, subject.scope, deps),
  };
}

export type ContractEdit = {
  documentId: string;
  /** The revision the editor started from. */
  revision: number;
  content: Partial<Record<ContractLanguage, unknown>>;
  issuedOn: string;
  checkLanguage: ContractLanguage | null;
};

/** Autosave. Not audited one by one: a draft says nothing to anybody yet. */
export async function saveContractDraft(
  edit: ContractEdit,
  deps: ContractDeps = {},
): Promise<{ revision: number }> {
  if (!isDateValue(edit.issuedOn)) throw new ContractError("invalid_date");

  return inTransaction(deps, async (tx) => {
    const record = await findContract(tx, edit.documentId);
    if (record.status !== "DRAFT") throw new ContractError("not_a_draft");
    const rules = rulesOf(record.kind);
    const { values } = await liveDraft(tx, record, await rules.read(tx, record));
    const content = Object.fromEntries(
      rules.languages.map((language) => [
        language,
        parseEditedContent(edit.content[language], record.kind, values.previousFee !== null),
      ]),
    ) as ContractTexts;

    const saved = await tx.contractDocument.updateMany({
      where: { id: record.id, revision: edit.revision, status: "DRAFT" },
      data: {
        ...contentColumns(content),
        ...(rules.datedByForm ? {} : { issuedOn: fromIsoDay(edit.issuedOn) }),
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
 * happens to the pay, and an earlier unsigned version of the same document is void.
 */
export async function finishContract(
  input: { documentId: string; revision: number },
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  await inTransaction(deps, async (tx) => {
    const record = await findContract(tx, input.documentId);
    if (record.status !== "DRAFT") throw new ContractError("not_a_draft");
    const subject = await rulesOf(record.kind).lock(tx, record);
    const { content, values } = await liveDraft(tx, record, subject);
    if (Object.values(content).some((text) => listGaps(text).length > 0)) {
      throw new ContractError("gaps_left");
    }

    const finished = await tx.contractDocument.updateMany({
      where: { id: record.id, revision: input.revision, status: "DRAFT" },
      data: {
        ...payColumns(record.kind, values),
        ...contentColumns(content),
        status: "DOWNLOADED",
        downloadedAt: deps.now ?? new Date(),
        termination: Prisma.DbNull,
        revision: { increment: 1 },
      },
    });
    if (finished.count === 0) throw new ContractError("conflict");
    await voidUnsignedVersions(tx, record);
    await audit(tx, actor, {
      action: "contract_document.finished",
      targetType: "contract_document",
      targetId: record.id,
      after: auditOf(record),
    });
  });
}

/** An edit of a finished document: its text goes on in a new version, the finished one stays. */
export async function createNextVersion(
  input: { documentId: string; today: string },
  actor: ActorContext,
  deps: ContractDeps = {},
): Promise<{ id: string }> {
  return inTransaction(deps, async (tx) => {
    const source = await findContract(tx, input.documentId);
    if (source.status !== "DOWNLOADED" && source.status !== "SIGNED") {
      throw new ContractError("wrong_status");
    }
    const contentHu = parseStoredContent(source.contentHu);
    // Only a signed file, with no text to go on from.
    if (!contentHu) throw new ContractError("wrong_status");
    const contentEn = parseStoredContent(source.contentEn);

    const rules = rulesOf(source.kind);
    const { terms, scope, buildReference } = await rules.lock(tx, source);
    const versions = await listVersions(tx, source);
    const draft = versions.find((version) => version.status === "DRAFT");
    if (draft) return { id: draft.id };
    if (await rules.findOpenDraft?.(tx, source.memberId)) throw new ContractError("draft_open");

    const version = nextVersion(versions);
    const reference = buildReference(terms.effectiveFrom, version);
    const issuedOn = rules.datedByForm ? toIsoDay(source.issuedOn) : input.today;
    const values = { ...terms, issuedOn };
    const details = await loadDetails(tx, scope);
    const copy = (content: ContractContent, language: ContractLanguage) =>
      rules.copy(content, { language, details, reference, values });

    return insertDraft(
      tx,
      {
        kind: source.kind,
        memberId: source.memberId,
        projectAssignmentId: source.projectAssignmentId,
        ...{ terms, version, reference, issuedOn },
        content: { hu: copy(contentHu, "hu"), en: contentEn && copy(contentEn, "en") },
      },
      actor,
    );
  });
}

/** Removes a draft for good, or marks an unsigned finished document as void. */
export async function withdrawContract(
  documentId: string,
  actor: ActorContext,
  deps: ContractDeps = {},
): Promise<{ removed: boolean }> {
  return inTransaction(deps, async (tx) => {
    const record = await findContract(tx, documentId);
    if (record.status !== "DRAFT" && record.status !== "DOWNLOADED") {
      throw new ContractError("wrong_status");
    }
    const removed = record.status === "DRAFT";
    // Only as it was read: a signed copy may have been filed since.
    const unchanged = { id: record.id, status: record.status };
    const { count } = removed
      ? await tx.contractDocument.deleteMany({ where: unchanged })
      : await tx.contractDocument.updateMany({ where: unchanged, data: { status: "VOID" } });
    if (count === 0) throw new ContractError("wrong_status");

    await audit(tx, actor, {
      action: removed ? "contract_document.draft_deleted" : "contract_document.voided",
      targetType: "contract_document",
      targetId: record.id,
      before: auditOf(record),
    });
    return { removed };
  });
}

/** "Keep for next time": the project's part of this text becomes what its next orders start from. */
export async function keepProjectTerms(
  documentId: string,
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  await inTransaction(deps, async (tx) => {
    const record = await findContract(tx, documentId);
    if (record.kind !== "order") throw new ContractError("not_found");
    const subject = await orderRules.read(tx, record);
    const { content } = await liveDraft(tx, record, subject);
    if (!content.hu || !content.en) throw new ContractError("not_found");
    await saveDetails(
      subject.scope,
      { ...projectTermsOf(content.en, "en"), ...projectTermsOf(content.hu, "hu") },
      actor,
      { ...deps, tx },
    );
  });
}

/**
 * A draft as it stands today: with the pay the app has now and the details given since. A finished
 * document is returned exactly as it was closed.
 */
async function liveDraft(
  tx: ContractTx,
  record: ContractRecord,
  { terms, scope }: ContractSubject,
): Promise<{ content: ContractTexts; values: ContractValues; stale: boolean }> {
  const { languages, align } = rulesOf(record.kind);
  const texts = { hu: record.contentHu, en: record.contentEn };
  const stored = storedValues(record);
  const contentWith = (
    change: (content: ContractContent, language: ContractLanguage) => ContractContent,
  ) =>
    Object.fromEntries(
      languages.flatMap((language) => {
        const content = parseStoredContent(texts[language]);
        return content ? [[language, change(content, language)]] : [];
      }),
    ) as ContractTexts;

  if (record.status !== "DRAFT") {
    return { content: contentWith((content) => content), values: stored, stale: false };
  }

  const values = terms ? { ...terms, issuedOn: stored.issuedOn } : stored;
  const details = await loadDetails(tx, scope);
  const { reference } = record;
  return {
    content: contentWith((content, language) =>
      fillGaps(align(content, { language, details, reference, values }), details, language),
    ),
    values,
    stale: !terms,
  };
}

function contentColumns(content: ContractTexts) {
  return {
    ...(content.hu ? { contentHu: asJson(content.hu) } : {}),
    ...(content.en ? { contentEn: asJson(content.en) } : {}),
  };
}

function toLanguage(value: string | null): ContractLanguage | null {
  return value === "hu" || value === "en" ? value : null;
}
