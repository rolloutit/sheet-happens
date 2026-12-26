import { shiftDateValue } from "@/src/lib/leave-days";
import { prisma } from "@/src/server/db/client";
import type { QuickSendStatus } from "@/src/server/db/generated/enums";
import { invoiceNumberKey, isUsableInvoiceNumber } from "@/src/server/invoices/invoice-number";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";

import {
  fetchQuickExpense,
  fetchQuickExpenses,
  isQuickConfigured,
  type QuickDeps,
  type QuickExpenseDetail,
} from "./client";
import { DAYS_AFTER_MONTH, findInvoice, fromCents } from "./compare";
import { QuickError, type QuickErrorCode } from "./errors";
import { isQuickAutoSendOn } from "./sends";

/** An item in QUiCK that may be the invoice, as somebody can recognize it there. */
export type QuickSuspect = {
  expenseId: number;
  invoiceNumber: string | null;
  partnerName: string | null;
  /** Null while QUiCK has not read it. */
  amount: string | null;
  currencyCode: string | null;
  fulfilledOn: string | null;
  filename: string | null;
};

/** One accepted invoice of one month. An invoice for two months is in the list with both. */
export type QuickMissingInvoice = {
  invoiceId: string;
  timesheetId: string;
  memberId: string;
  memberName: string;
  invoiceNumber: string;
  /** Not when a bank account number or a word was given for it. */
  hasUsableNumber: boolean;
  isCancellation: boolean;
  /** Like `2026-11`. */
  month: string;
  amount: string;
  currencyCode: string;
  acceptedAt: string | null;
  /**
   * Without a partner it cannot be looked for, so it may be there. `not_split`: it is there, and
   * dividing it was asked for and is not done.
   */
  reason: "not_found" | "no_partner" | "not_split";
  /** Whether an admin may ask for it now. A cancellation is left to a person. */
  canSend: boolean;
  /** Where it stands in the queue. Null when it was never put there. */
  send: { status: QuickSendStatus; lastError: QuickErrorCode | null } | null;
  /** What an admin has to decide about before it can go on. */
  suspect: QuickSuspect | null;
};

export type QuickMissingInvoices = {
  /** The first and the last month looked at. */
  from: string;
  to: string;
  acceptedCount: number;
  /** Whether an invoice goes to QUiCK when it is accepted. */
  sendsOnAccept: boolean;
  /** Null when QUiCK could not be asked; `quickError` says why. */
  invoices: QuickMissingInvoice[] | null;
  quickError: QuickErrorCode | null;
};

const MONTHS_BACK = 6;
/** How many single items are asked for at the same time. */
const ITEMS_AT_ONCE = 5;

/**
 * The accepted contractor invoices of the last months that are not in QUiCK, or are there and could not
 * be divided. Only reads.
 */
export async function getQuickMissingInvoices(
  today: string,
  deps: QuickDeps = {},
): Promise<QuickMissingInvoices> {
  const [year, month] = today.split("-").map(Number) as [number, number];
  const first = formatDateOnly(new Date(Date.UTC(year, month - 1 - MONTHS_BACK, 1)));
  const range = { from: first.slice(0, 7), to: today.slice(0, 7) };

  const accepted = await prisma.contractorInvoice.findMany({
    where: { status: "ACCEPTED", timesheet: { periodStart: { gte: parseDateOnly(first) } } },
    select: {
      ...{ id: true, invoiceNumber: true, declaredAmount: true, currencyCode: true },
      ...{ role: true, reviewedAt: true },
      timesheet: {
        select: {
          ...{ id: true, periodStart: true, contractorMemberId: true },
          contractor: {
            select: {
              displayName: true,
              quickMemberPairing: { select: { partnerId: true } },
              quickSends: {
                where: { kind: "INVOICE" },
                select: {
                  ...{ documentKey: true, status: true, lastError: true },
                  ...{ suspectExpenseId: true, confirmedExpenseId: true },
                },
              },
            },
          },
        },
      },
    },
  });
  const base = {
    ...{ ...range, acceptedCount: accepted.length },
    sendsOnAccept: isQuickAutoSendOn(deps.env),
  };
  if (!isQuickConfigured(deps.env)) {
    return { ...base, invoices: null, quickError: "not_configured" };
  }

  const sendOf = ({ timesheet, invoiceNumber }: (typeof accepted)[number]) => {
    const key = invoiceNumberKey(invoiceNumber);
    return timesheet.contractor.quickSends.find(({ documentKey }) => documentKey === key) ?? null;
  };
  let inQuick: Awaited<ReturnType<typeof fetchQuickExpenses>>;
  const items = new Map<number, QuickExpenseDetail>();
  const readItems = async (ids: number[]) => {
    for (let start = 0; start < ids.length; start += ITEMS_AT_ONCE) {
      const batch = ids.slice(start, start + ITEMS_AT_ONCE);
      for (const item of await Promise.all(batch.map((id) => fetchQuickExpense(id, deps)))) {
        if (item) items.set(item.id, item);
      }
    }
  };
  try {
    // By id, not from the list: their dates and numbers may be wrong there.
    const named = accepted.flatMap((invoice) => {
      const send = sendOf(invoice);
      return [send?.suspectExpenseId, send?.confirmedExpenseId].filter((id) => id != null);
    });
    [inQuick] = await Promise.all([
      // The fulfilment date of an invoice may also be some weeks after its month.
      accepted.length
        ? fetchQuickExpenses({ from: first, to: shiftDateValue(today, DAYS_AFTER_MONTH) }, deps)
        : { expenses: [], costTypeNames: new Map<number, string>() },
      readItems([...new Set(named)]),
    ]);
  } catch (error) {
    if (!(error instanceof QuickError)) throw error;
    return { ...base, invoices: null, quickError: error.code };
  }

  const invoices = accepted.flatMap((invoice): QuickMissingInvoice[] => {
    const { timesheet, invoiceNumber } = invoice;
    const { displayName, quickMemberPairing } = timesheet.contractor;
    const partnerId = quickMemberPairing?.partnerId ?? null;
    const send = sendOf(invoice);
    const isThere =
      items.has(send?.confirmedExpenseId ?? -1) ||
      (partnerId !== null && findInvoice(inQuick.expenses, partnerId, invoiceNumber) !== null);
    const isDone =
      !send || send.status === "SENT" || (send.status === "SKIPPED" && !send.lastError);
    if (isThere && isDone) return [];
    const isWaiting = send?.status === "PENDING" && !send.lastError;
    const isCancellation = invoice.role === "CANCELLATION";
    const hasUsableNumber = isUsableInvoiceNumber(invoiceNumber);
    const suspect = items.get(send?.suspectExpenseId ?? -1);
    return [
      {
        ...{ invoiceId: invoice.id, timesheetId: timesheet.id, invoiceNumber },
        ...{ memberId: timesheet.contractorMemberId, memberName: displayName },
        ...{ isCancellation, hasUsableNumber },
        canSend: partnerId !== null && !isCancellation && !isWaiting && hasUsableNumber,
        month: formatDateOnly(timesheet.periodStart).slice(0, 7),
        ...{ amount: invoice.declaredAmount.toFixed(2), currencyCode: invoice.currencyCode },
        acceptedAt: invoice.reviewedAt?.toISOString() ?? null,
        reason: partnerId === null ? "no_partner" : isThere ? "not_split" : "not_found",
        // Only `sends.ts` writes it, and only codes.
        send: send && { status: send.status, lastError: send.lastError as QuickErrorCode | null },
        suspect: suspect && !isCancellation && hasUsableNumber ? toSuspect(suspect) : null,
      },
    ];
  });
  return {
    ...base,
    quickError: null,
    invoices: invoices.sort(
      (left, right) =>
        right.month.localeCompare(left.month) ||
        left.memberName.localeCompare(right.memberName, "hu"),
    ),
  };
}

function toSuspect(item: QuickExpenseDetail): QuickSuspect {
  const amounts = item.lines.flatMap(({ netCents }) => netCents ?? []);
  return {
    ...{ expenseId: item.id, invoiceNumber: item.invoiceNumber.trim() || null },
    ...{ partnerName: item.partnerName, filename: item.filename },
    ...{ currencyCode: item.currencyCode, fulfilledOn: item.fulfilledOn },
    amount: amounts.length ? fromCents(amounts.reduce((sum, cents) => sum + cents, 0)) : null,
  };
}
