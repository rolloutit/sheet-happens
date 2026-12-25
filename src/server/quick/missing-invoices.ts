import { shiftDateValue } from "@/src/lib/leave-days";
import { prisma } from "@/src/server/db/client";
import type { QuickSendStatus } from "@/src/server/db/generated/enums";
import { invoiceNumberKey } from "@/src/server/invoices/invoice-number";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";

import { fetchQuickExpenses, isQuickConfigured, type QuickDeps } from "./client";
import { DAYS_AFTER_MONTH, findInvoice } from "./compare";
import { QuickError, type QuickErrorCode } from "./errors";
import { isQuickAutoSendOn } from "./sends";

/** One accepted invoice of one month. An invoice for two months is in the list with both. */
export type QuickMissingInvoice = {
  invoiceId: string;
  timesheetId: string;
  memberId: string;
  memberName: string;
  invoiceNumber: string;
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
                select: { documentKey: true, status: true, lastError: true },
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

  let inQuick: Awaited<ReturnType<typeof fetchQuickExpenses>>;
  try {
    // The fulfilment date of an invoice may also be some weeks after its month.
    inQuick = accepted.length
      ? await fetchQuickExpenses({ from: first, to: shiftDateValue(today, DAYS_AFTER_MONTH) }, deps)
      : { expenses: [], costTypeNames: new Map() };
  } catch (error) {
    if (!(error instanceof QuickError)) throw error;
    return { ...base, invoices: null, quickError: error.code };
  }

  const invoices = accepted.flatMap((invoice): QuickMissingInvoice[] => {
    const { timesheet, invoiceNumber } = invoice;
    const { displayName, quickMemberPairing, quickSends } = timesheet.contractor;
    const partnerId = quickMemberPairing?.partnerId ?? null;
    const isThere =
      partnerId !== null && findInvoice(inQuick.expenses, partnerId, invoiceNumber) !== null;
    const key = invoiceNumberKey(invoiceNumber);
    const send = quickSends.find(({ documentKey }) => documentKey === key) ?? null;
    const isDone =
      !send || send.status === "SENT" || (send.status === "SKIPPED" && !send.lastError);
    if (isThere && isDone) return [];
    const isWaiting = send?.status === "PENDING" && !send.lastError;
    const isCancellation = invoice.role === "CANCELLATION";
    return [
      {
        ...{ invoiceId: invoice.id, timesheetId: timesheet.id, invoiceNumber },
        ...{ memberId: timesheet.contractorMemberId, memberName: displayName },
        ...{ isCancellation, canSend: partnerId !== null && !isCancellation && !isWaiting },
        month: formatDateOnly(timesheet.periodStart).slice(0, 7),
        ...{ amount: invoice.declaredAmount.toFixed(2), currencyCode: invoice.currencyCode },
        acceptedAt: invoice.reviewedAt?.toISOString() ?? null,
        reason: partnerId === null ? "no_partner" : isThere ? "not_split" : "not_found",
        // Only `sends.ts` writes it, and only codes.
        send: send && { status: send.status, lastError: send.lastError as QuickErrorCode | null },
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
