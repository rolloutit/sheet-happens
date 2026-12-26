import { shiftDateValue } from "@/src/lib/leave-days";
import { prisma } from "@/src/server/db/client";
import { hasInvoiceNumber } from "@/src/server/invoices/invoice-checks";
import {
  invoiceNumberKey,
  isUsableInvoiceNumber,
  readInvoiceNumbers,
} from "@/src/server/invoices/invoice-number";
import { getObjectStorage } from "@/src/server/storage";
import { formatDateOnly } from "@/src/server/time-tracking/dates";

import { fetchQuickExpenses, isQuickConfigured, type QuickDeps, type QuickExpense } from "./client";
import { DAYS_AFTER_MONTH, fromCents } from "./compare";
import { auditQuick, writeQuick, type QuickActor, type QuickTx } from "./cost-types";
import { QuickError } from "./errors";
import { readInvoiceText } from "./same-invoice";

/**
 * Correcting the number of an accepted invoice. People gave a bank account number for it, and an accepted
 * invoice cannot be uploaded again. Nothing is written in QUiCK by this.
 */

const NUMBER_LENGTH = 120;

export type InvoiceNumberCorrection = {
  invoiceId: string;
  /** The number that was on the page. */
  from: string;
  to: string;
  /** Whether the admin knows that another month has this number: one invoice for both. */
  isShared: boolean;
};

/**
 * Answers the other months with that number, like `2026-08`, when the admin was not told of them yet. Then
 * nothing is changed.
 */
export async function correctInvoiceNumber(
  { invoiceId, from, to: typed, isShared }: InvoiceNumberCorrection,
  actor: QuickActor,
  now = new Date(),
): Promise<{ sharedWith: string[] }> {
  const to = typed.replace(/\s+/g, " ").trim();
  if (to.length > NUMBER_LENGTH || !isUsableInvoiceNumber(to)) {
    throw new QuickError("invalid_number");
  }

  return writeQuick(async (tx) => {
    const invoice = await tx.contractorInvoice.findFirst({
      where: { id: invoiceId, status: "ACCEPTED", invoiceNumber: from },
      select: { timesheet: { select: { id: true, contractorMemberId: true } } },
    });
    if (!invoice) throw new QuickError("not_found");
    const { id: timesheetId, contractorMemberId: memberId } = invoice.timesheet;

    // A rejected one may be this very invoice, uploaded again.
    const others = await tx.contractorInvoice.findMany({
      where: {
        ...{ id: { not: invoiceId }, status: { in: ["UPLOADED", "ACCEPTED"] } },
        timesheet: { contractorMemberId: memberId },
      },
      select: { invoiceNumber: true, status: true, timesheet: { select: { periodStart: true } } },
    });
    const withNumber = (number: string) =>
      others.filter((other) => invoiceNumberKey(other.invoiceNumber) === invoiceNumberKey(number));
    if (!isShared && withNumber(to).length > 0) {
      const months = withNumber(to).map(({ timesheet }) =>
        formatDateOnly(timesheet.periodStart).slice(0, 7),
      );
      return { sharedWith: [...new Set(months)].sort() };
    }

    const { count } = await tx.contractorInvoice.updateMany({
      where: { id: invoiceId, status: "ACCEPTED", invoiceNumber: from },
      data: { invoiceNumber: to },
    });
    if (count === 0) throw new QuickError("not_found");
    if (!withNumber(from).some(({ status }) => status === "ACCEPTED")) {
      await moveSend(tx, { memberId, from, to, now });
    }
    await auditQuick(tx, actor, {
      ...{ action: "invoice.number_corrected", targetType: "contractor_invoice" },
      ...{ targetId: invoiceId, before: { invoiceNumber: from } },
      after: { invoiceNumber: to, timesheetId, memberId },
    });
    return { sharedWith: [] };
  });
}

/** What the queue knows of the invoice goes with it, or its item in QUiCK would be taken for another one. */
async function moveSend(
  tx: QuickTx,
  { memberId, from, to, now }: { memberId: string; from: string; to: string; now: Date },
) {
  const [oldKey, newKey] = [from, to].map(invoiceNumberKey) as [string, string];
  if (oldKey === newKey) return;
  const key = (documentKey: string) => ({
    kind_memberId_documentKey: { kind: "INVOICE" as const, memberId, documentKey },
  });
  const send = await tx.quickSend.findUnique({ where: key(oldKey) });
  // Without an accepted invoice the old one does nothing.
  if (!send || (await tx.quickSend.findUnique({ where: key(newKey) }))) return;
  const isDue = send.status === "PENDING" || send.status === "FAILED";
  // An item that was only found by the wrong number is another document. It is looked for again.
  const isItsOwn = send.isOwnUpload || send.confirmedExpenseId !== null;
  if (!isDue && !isItsOwn && !send.uploadStartedAt) {
    await tx.quickSend.delete({ where: { id: send.id } });
    return;
  }
  await tx.quickSend.update({
    where: { id: send.id },
    data: {
      documentKey: newKey,
      ...(isItsOwn ? {} : { expenseId: null, sentAt: null }),
      // These were told apart by the wrong number.
      ...{ otherExpenseIds: [], suspectExpenseId: null },
      ...(isDue && {
        ...{ status: "PENDING", attemptCount: 0, lastError: null },
        ...{ requestedAt: now, nextAttemptAt: now },
      }),
    },
  });
}

export type InvoiceNumberSuggestion = {
  invoiceNumber: string;
  /** Of the item in QUiCK. Null when it was only read from the PDF. */
  inQuick: { amount: string; currencyCode: string | null } | null;
  isOnPdf: boolean;
};

/**
 * What the number may be: that of an item of the person in QUiCK that is on the PDF or has the same
 * amount, or what the PDF calls its number. Whatever cannot be reached is left out.
 */
export async function suggestInvoiceNumbers(
  invoiceId: string,
  deps: QuickDeps = {},
): Promise<InvoiceNumberSuggestion[]> {
  const invoice = await prisma.contractorInvoice.findFirst({
    where: { id: invoiceId, status: "ACCEPTED" },
    select: {
      ...{ declaredAmount: true, currencyCode: true },
      document: { select: { storageBucket: true, storageKey: true } },
      timesheetRevision: { select: { totalAmount: true } },
      timesheet: {
        select: {
          ...{ periodStart: true, periodEnd: true, contractorMemberId: true },
          contractor: { select: { quickMemberPairing: { select: { partnerId: true } } } },
        },
      },
    },
  });
  if (!invoice) throw new QuickError("not_found");
  const { timesheet, document } = invoice;
  const partnerId = timesheet.contractor.quickMemberPairing?.partnerId ?? null;

  const readPdf = async () => {
    const { storageBucket: bucket, storageKey: key } = document;
    const { body } = await (deps.storage ?? getObjectStorage)().getObject({ bucket, key });
    return (await readInvoiceText(body, deps)).text;
  };
  const readItems = async () => {
    if (partnerId === null || !isQuickConfigured(deps.env)) return [];
    const from = formatDateOnly(timesheet.periodStart);
    const to = shiftDateValue(formatDateOnly(timesheet.periodEnd), DAYS_AFTER_MONTH);
    return (await fetchQuickExpenses({ from, to }, deps)).expenses;
  };
  const [text, items, others] = await Promise.all([
    readPdf().catch((error) => failed("file", error, "")),
    readItems().catch((error) => failed("QUiCK", error, [] as QuickExpense[])),
    prisma.contractorInvoice.findMany({
      where: {
        ...{ id: { not: invoiceId }, status: { in: ["UPLOADED", "ACCEPTED"] } },
        timesheet: { contractorMemberId: timesheet.contractorMemberId },
      },
      select: { invoiceNumber: true },
    }),
  ]);

  const known = new Set(others.map(({ invoiceNumber }) => invoiceNumberKey(invoiceNumber)));
  const cents = Math.round(
    Number(invoice.timesheetRevision.totalAmount ?? invoice.declaredAmount) * 100,
  );
  const inQuick = items.flatMap((item): (InvoiceNumberSuggestion & { fits: boolean })[] => {
    const invoiceNumber = item.invoiceNumber.trim();
    if (item.partnerId !== partnerId || !isUsableInvoiceNumber(invoiceNumber)) return [];
    if (known.has(invoiceNumberKey(invoiceNumber))) return [];
    const net = item.assignments.reduce((sum, { netCents }) => sum + netCents, 0);
    const { currencyCode } = item;
    return [
      {
        ...{ invoiceNumber, isOnPdf: hasInvoiceNumber(text, invoiceNumber) },
        inQuick: { amount: fromCents(net), currencyCode },
        fits: currencyCode === invoice.currencyCode && Math.abs(net - cents) <= 100,
      },
    ];
  });
  const sure = inQuick.filter(({ isOnPdf }) => isOnPdf);
  const found = sure.length > 0 ? sure : inQuick.filter(({ fits }) => fits);
  const suggestions = found.map(({ invoiceNumber, inQuick, isOnPdf }) => ({
    ...{ invoiceNumber, inQuick, isOnPdf },
  }));
  if (sure.length > 0) return suggestions;
  const fromPdf = readInvoiceNumbers(text)
    .filter((number) => !known.has(invoiceNumberKey(number)))
    .map((invoiceNumber) => ({ invoiceNumber, inQuick: null, isOnPdf: true }));
  return [...suggestions, ...fromPdf];
}

function failed<Value>(what: string, error: unknown, instead: Value): Value {
  const name = error instanceof Error ? error.name : "unknown";
  console.error(`[quick] No number was suggested from the ${what}.`, name);
  return instead;
}
