import { prisma } from "@/src/server/db/client";
import type { QuickSendKind } from "@/src/server/db/generated/enums";
import { invoiceNumberKey, isUsableInvoiceNumber } from "@/src/server/invoices/invoice-number";

import { isQuickConfigured, type QuickDeps } from "./client";
import {
  auditQuick,
  QUEUE,
  syncQuickCostTypes,
  writeQuick,
  type QuickActor,
  type QuickTx,
} from "./cost-types";
import { QuickError, type QuickErrorCode } from "./errors";
import { sendInvoice } from "./invoices";
import { sendPayslip } from "./payslips";
import { createQuickCostType } from "./writer";

/**
 * The queue of what is to be booked in QUiCK, and the only thing that writes there.
 *
 * Runs in the notification dispatcher's tick, so under its advisory lock, one instance at a time. What
 * a kind of document is and how it is booked is a `QuickSender`; everything that keeps it from being
 * there twice is here. A row whose upload was started is only looked for in QUiCK from then on, never
 * uploaded again, whatever became of the answer. If it never turns up, the row gives up and says so,
 * and somebody uploads the document by hand: the daily retry finds that one.
 */

const MINUTE_MS = 60_000;
const RETRY_DELAYS_MS = [1, 5, 15, 60, 180, 360, 720, 1440].map((minutes) => minutes * MINUTE_MS);
const FAILED_RETRY_DELAY_MS = 1440 * MINUTE_MS;
const BATCH_SIZE = 25;
/** The tick holds the dispatcher's lock, and each request may take up to its timeout. */
const TICK_BUDGET_MS = 30_000;

/** One document at one attempt, with what is to be booked as it is known now. */
export type QuickDocument = {
  /** Our ids of the cost types it is booked on. */
  costTypeIds: string[];
  /** The item in QUiCK: the known one, or one that got there another way. */
  find: (expenseId: number | null) => Promise<{
    expenseId: number;
    /** Somebody checked it already, and its amounts can no longer change. */
    isLocked: boolean;
    /** What somebody should know about a locked one. */
    difference: QuickErrorCode | null;
  } | null>;
  /** Everything that can fail before the request, which it answers. That throws `unclear` when the
   * document may have arrived. */
  prepareUpload: () => Promise<() => Promise<number>>;
  /** Books the split. Must leave the same result when it is done twice. */
  book: (
    expenseId: number,
    quickIdOf: (costTypeId: string) => number,
    item: QuickItemOrigin & { now: Date },
  ) => Promise<void>;
};
export type QuickItemOrigin = {
  /** Uploaded by this row. What QUiCK read from the file is then ours to correct. */
  isOwnUpload: boolean;
  /** Then somebody may have changed since what QUiCK read. */
  isBookedBefore: boolean;
  /** How long ago, because QUiCK reads the file some time later and does not say when it is done. */
  uploadedMsAgo: number;
};
/** Null when there is nothing to book any more. */
export type QuickSender = (
  row: {
    memberId: string;
    documentKey: string;
    /** What an admin decided about items that may be this document. */
    confirmedExpenseId: number | null;
    otherExpenseIds: number[];
  },
  deps: QuickDeps,
) => Promise<QuickDocument | null>;
export type QuickSenders = Partial<Record<QuickSendKind, QuickSender>>;

/** How each kind is sent. */
const SENDERS: QuickSenders = { INVOICE: sendInvoice, PAYSLIP: sendPayslip };

/** Sending on acceptance is switched on apart from the token, which reading needs too. */
export const QUICK_AUTO_SEND_ENV = "QUICK_SEND_ACCEPTED_INVOICES";
export const isQuickAutoSendOn = (env: QuickDeps["env"] = process.env) =>
  isQuickConfigured(env) && env[QUICK_AUTO_SEND_ENV]?.trim() === "true";

export type QuickSendRunResult = {
  sent: number;
  skipped: number;
  retrying: number;
  failed: number;
};

/**
 * Asks for a document to be booked. Asking again books it anew over the same item, which is how a
 * changed split gets there.
 */
export async function requestQuickSend(
  document: { kind: QuickSendKind; memberId: string; documentKey: string },
  db: Pick<typeof prisma, "quickSend"> = prisma,
  now = new Date(),
) {
  await db.quickSend.upsert({
    where: { kind_memberId_documentKey: document },
    create: { ...document, requestedAt: now, nextAttemptAt: now },
    update: {
      ...{ status: "PENDING", attemptCount: 0, lastError: null },
      ...{ requestedAt: now, nextAttemptAt: now, suspectExpenseId: null },
    },
  });
}

/** Called with the acceptance, in its transaction: either both are there or neither. */
export async function queueAcceptedInvoice(
  tx: QuickTx,
  { memberId, invoiceNumber }: { memberId: string; invoiceNumber: string },
  now: Date,
) {
  if (!isQuickAutoSendOn()) return;
  const documentKey = invoiceNumberKey(invoiceNumber);
  await requestQuickSend({ kind: "INVOICE", memberId, documentKey }, tx, now);
}

/** An admin asks for one accepted invoice. It goes with the next tick, not at once. */
export async function requestInvoiceSend(
  invoiceId: string,
  actor: QuickActor,
  deps: QuickDeps & { now?: Date } = {},
) {
  if (!isQuickConfigured(deps.env)) throw new QuickError("not_configured");
  await prisma.$transaction(async (tx) => {
    const invoice = await tx.contractorInvoice.findFirst({
      where: { id: invoiceId, status: "ACCEPTED", role: { not: "CANCELLATION" } },
      select: { invoiceNumber: true, timesheet: { select: { contractorMemberId: true } } },
    });
    if (!invoice) throw new QuickError("not_found");
    if (!isUsableInvoiceNumber(invoice.invoiceNumber)) throw new QuickError("invalid_number");
    const memberId = invoice.timesheet.contractorMemberId;
    const documentKey = invoiceNumberKey(invoice.invoiceNumber);
    await requestQuickSend({ kind: "INVOICE", memberId, documentKey }, tx, deps.now);
    await auditQuick(tx, actor, {
      ...{ action: "quick_send.requested", targetType: "contractor_invoice", targetId: invoiceId },
      after: { kind: "INVOICE", memberId },
    });
  });
}

/** One tick. Never throws: a fault of QUiCK, or one here, must not stop the notifications. */
export async function processQuickSends(input: {
  now: Date;
  senders?: QuickSenders;
  deps?: QuickDeps;
  budgetMs?: number;
}): Promise<QuickSendRunResult> {
  const { now, senders = SENDERS, deps = {}, budgetMs = TICK_BUDGET_MS } = input;
  const result = { sent: 0, skipped: 0, retrying: 0, failed: 0 };
  const kinds = Object.keys(senders) as QuickSendKind[];
  if (kinds.length === 0 || !isQuickConfigured(deps.env)) return result;

  const startedAt = Date.now();
  try {
    const rows = await prisma.quickSend.findMany({
      where: {
        // One that gave up comes back once a day.
        status: { in: ["PENDING", "FAILED"] },
        kind: { in: kinds },
        nextAttemptAt: { lte: now },
      },
      orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
      take: BATCH_SIZE,
    });
    for (const [index, row] of rows.entries()) {
      // The rest stay due for the next tick.
      if (index > 0 && Date.now() - startedAt >= budgetMs) break;
      result[await attempt(row, senders[row.kind]!, deps, now)] += 1;
    }
  } catch (error) {
    console.error("[quick] Tick failed.", nameOf(error));
  }
  return result;
}

type SendRow = Awaited<ReturnType<typeof prisma.quickSend.findFirstOrThrow>>;

async function attempt(row: SendRow, sender: QuickSender, deps: QuickDeps, now: Date) {
  // Somebody may ask for it again while it is being sent: then it stays due with the new content.
  const asRequested = { id: row.id, requestedAt: row.requestedAt };
  const done = { attemptCount: 0, lastAttemptAt: now, lastError: null, suspectExpenseId: null };

  try {
    const document = await sender(row, deps);
    const known = document && (await document.find(row.expenseId));
    if (!document || known?.isLocked) {
      if (known) await rememberExpense(row, known.expenseId);
      await prisma.quickSend.updateMany({
        where: asRequested,
        data: { ...done, status: "SKIPPED", lastError: known?.difference ?? null },
      });
      return "skipped";
    }

    const expenseId = known?.expenseId ?? (await uploadOnce(row, document, now));
    const isOwnUpload = known ? await rememberExpense(row, expenseId) : true;
    const uploadedAt = known ? row.uploadStartedAt : now;
    // Only now that the cost is there: a document that never arrives leaves no new type behind.
    const quickIds = await createMissingCostTypes(document.costTypeIds, deps);
    const quickIdOf = (costTypeId: string) => {
      const quickId = quickIds.get(costTypeId);
      if (quickId === undefined) throw new QuickError("unknown_cost_type");
      return quickId;
    };
    const uploadedMsAgo = uploadedAt ? now.getTime() - uploadedAt.getTime() : Infinity;
    await document.book(expenseId, quickIdOf, {
      ...{ isOwnUpload, isBookedBefore: row.sentAt !== null, uploadedMsAgo, now },
    });

    await prisma.$transaction(async (tx) => {
      await tx.quickSend.update({ where: { id: row.id }, data: { sentAt: now } });
      await tx.quickSend.updateMany({ where: asRequested, data: { ...done, status: "SENT" } });
      await auditQuick(tx, QUEUE, {
        ...{ action: "quick_send.sent", targetType: "quick_send", targetId: row.id },
        // No number and no amount: what is booked is pay data.
        after: { kind: row.kind, memberId: row.memberId, expenseId },
      });
    });
    return "sent";
  } catch (error) {
    const attemptCount = row.attemptCount + 1;
    const gaveUp = attemptCount >= RETRY_DELAYS_MS.length;
    const delay = gaveUp ? FAILED_RETRY_DELAY_MS : RETRY_DELAYS_MS[attemptCount - 1]!;
    const lastError: QuickErrorCode = error instanceof QuickError ? error.code : "unexpected";
    const suspectExpenseId = error instanceof QuickError ? error.suspectExpenseId : null;
    console.error(`[quick] Sending ${row.kind} ${row.id} failed.`, lastError, nameOf(error));
    await prisma.quickSend.updateMany({
      where: asRequested,
      data: {
        ...{ status: gaveUp ? "FAILED" : "PENDING", attemptCount, lastError, lastAttemptAt: now },
        ...{ nextAttemptAt: new Date(now.getTime() + delay), suspectExpenseId },
      },
    });
    return gaveUp ? "failed" : "retrying";
  }
}

/**
 * Whether or not it was asked for again meanwhile: the item is there. Answers whether it is our own
 * upload. One that was found is not, even when an upload of ours was deleted there before.
 */
async function rememberExpense(row: SendRow, expenseId: number) {
  const isOwnUpload = row.isOwnUpload && row.expenseId === expenseId;
  await prisma.quickSend.update({ where: { id: row.id }, data: { expenseId, isOwnUpload } });
  return isOwnUpload;
}

/** The mark is in the database before the request is made, so not even a crash uploads it twice. */
async function uploadOnce(row: SendRow, document: QuickDocument, now: Date) {
  if (row.uploadStartedAt) throw new QuickError("unclear");
  const upload = await document.prepareUpload();
  const { count } = await prisma.quickSend.updateMany({
    where: { id: row.id, uploadStartedAt: null },
    data: { uploadStartedAt: now },
  });
  if (count === 0) throw new QuickError("unclear");

  let expenseId: number;
  try {
    expenseId = await upload();
  } catch (error) {
    const wasRefused =
      error instanceof QuickError &&
      ["not_configured", "unauthorized", "rate_limited", "rejected"].includes(error.code);
    if (wasRefused) {
      await prisma.quickSend.update({ where: { id: row.id }, data: { uploadStartedAt: null } });
    }
    throw error;
  }
  await prisma.quickSend.update({
    where: { id: row.id },
    data: { expenseId, isOwnUpload: true },
  });
  return expenseId;
}

/**
 * QUiCK's ids of the cost types. One that is only marked as to be created is made now, unless QUiCK has
 * one of that name by then: somebody may have added it, or the answer to an earlier try was lost.
 */
export async function createMissingCostTypes(
  costTypeIds: readonly string[],
  deps: QuickDeps = {},
): Promise<Map<string, number>> {
  const ids = [...new Set(costTypeIds)];
  const load = async () => {
    const types = await prisma.quickCostType.findMany({ where: { id: { in: ids } } });
    if (types.length < ids.length) throw new QuickError("unknown_cost_type");
    return types;
  };

  let types = await load();
  if (types.some(({ quickId }) => quickId === null)) {
    await syncQuickCostTypes(QUEUE, deps);
    types = await load();
  }
  if (types.some(({ missingSince }) => missingSince !== null)) {
    throw new QuickError("cost_type_gone");
  }

  const quickIds = new Map<string, number>();
  for (const { id, name, quickId: known } of types) {
    const quickId = known ?? (await createQuickCostType(name, deps));
    quickIds.set(id, quickId);
    if (known !== null) continue;
    await writeQuick(async (tx) => {
      // Fetching the list at this moment may have written the same id already.
      const { count } = await tx.quickCostType.updateMany({
        where: { id, quickId: null },
        data: { quickId, pendingKey: null },
      });
      if (count === 0) return;
      await auditQuick(tx, QUEUE, {
        ...{ action: "quick_cost_types.created", targetType: "quick_pairing", targetId: id },
        after: { name, quickId },
      });
    });
  }
  return quickIds;
}

const nameOf = (error: unknown) => (error instanceof Error ? error.name : "unknown");
