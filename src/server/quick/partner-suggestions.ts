import { shiftDateValue } from "@/src/lib/leave-days";
import { prisma } from "@/src/server/db/client";
import { invoiceNumberKey } from "@/src/server/invoices/invoice-number";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";

import { fetchQuickExpenses, type QuickDeps, type QuickExpense, type QuickPartner } from "./client";
import { DAYS_AFTER_MONTH } from "./compare";
import { QuickError } from "./errors";
import { suggestPerson } from "./names";

export type QuickPartnerSuggestion = {
  partner: QuickPartner;
  /** The accepted invoice that is under this partner in QUiCK. Null when the name says it. */
  invoiceNumber: string | null;
};
type Unpaired = { memberId: string; memberName: string; isEmployee: boolean };

const MONTHS_BACK = 6;
const EXPENSES_KEPT_MS = 10 * 60 * 1000;
let keptExpenses: { at: number; from: string; expenses: QuickExpense[] } | null = null;

/**
 * Who the people without a partner may be in QUiCK. An accepted invoice that is there with the same
 * number and amount says it best, because a contractor's company can have any name. Otherwise the name
 * does. A suggestion is only shown: an admin saves it.
 */
export async function suggestPartners(
  people: readonly Unpaired[],
  /** Those that are nobody's yet. */
  partners: readonly QuickPartner[],
  today: string,
  deps: QuickDeps,
): Promise<Map<string, QuickPartnerSuggestion>> {
  const byInvoice = await partnersOfInvoices(
    people.filter(({ isEmployee }) => !isEmployee).map(({ memberId }) => memberId),
    ...([today, deps] as const),
  );
  const partnerById = new Map(partners.map((partner) => [partner.id, partner]));

  const suggestions = new Map<string, QuickPartnerSuggestion>();
  for (const { memberId, memberName, isEmployee } of people) {
    const found = byInvoice.get(memberId);
    // When the one on the invoice cannot be offered, somebody with their name is still the wrong one.
    const partner = found
      ? partnerById.get(found.partnerId)
      : suggestPerson(memberName, partners, { isEmployee });
    if (partner)
      suggestions.set(memberId, { partner, invoiceNumber: found?.invoiceNumber ?? null });
  }

  // One partner cannot be two people, and nothing tells which of them it is.
  const uses = new Map<number, number>();
  for (const { partner } of suggestions.values()) {
    uses.set(partner.id, (uses.get(partner.id) ?? 0) + 1);
  }
  return new Map([...suggestions].filter(([, { partner }]) => uses.get(partner.id) === 1));
}

/** Whose name the accepted invoices of the last months are under, where all of them agree. */
async function partnersOfInvoices(memberIds: string[], today: string, deps: QuickDeps) {
  const issuers = new Map<string, { partnerId: number; invoiceNumber: string }>();
  if (memberIds.length === 0) return issuers;
  const [year, month] = today.split("-").map(Number) as [number, number];
  const from = formatDateOnly(new Date(Date.UTC(year, month - 1 - MONTHS_BACK, 1)));

  const accepted = await prisma.contractorInvoice.findMany({
    where: {
      ...{ status: "ACCEPTED", role: { not: "CANCELLATION" } },
      timesheet: {
        contractorMemberId: { in: memberIds },
        periodStart: { gte: parseDateOnly(from) },
      },
    },
    orderBy: { timesheet: { periodStart: "desc" } },
    select: {
      ...{ invoiceNumber: true, declaredAmount: true, currencyCode: true },
      timesheet: { select: { contractorMemberId: true } },
    },
  });
  if (accepted.length === 0) return issuers;

  const expenses = await listExpenses(from, today, deps);
  const conflicting = new Set<string>();
  for (const { timesheet, invoiceNumber, declaredAmount, currencyCode } of accepted) {
    const memberId = timesheet.contractorMemberId;
    const key = invoiceNumberKey(invoiceNumber);
    const cents = Math.round(Number(declaredAmount) * 100);
    // Many use numbers like `2026-4`, so the number alone does not say whose it is.
    const same = expenses.filter(
      (item) =>
        item.partnerId !== null &&
        invoiceNumberKey(item.invoiceNumber) === key &&
        item.currencyCode === currencyCode &&
        Math.abs(netOf(item) - cents) <= 100,
    );
    for (const { partnerId } of same) {
      const known = issuers.get(memberId);
      if (known && known.partnerId !== partnerId) conflicting.add(memberId);
      else issuers.set(memberId, known ?? { partnerId: partnerId!, invoiceNumber });
    }
  }
  for (const memberId of conflicting) issuers.delete(memberId);
  return issuers;
}

/** Kept in memory for ten minutes, as the page is read again after every save. */
async function listExpenses(from: string, today: string, deps: QuickDeps) {
  const isKept =
    keptExpenses?.from === from && Date.now() - keptExpenses.at <= EXPENSES_KEPT_MS && !deps.fetch;
  if (isKept) return keptExpenses!.expenses;
  try {
    const range = { from, to: shiftDateValue(today, DAYS_AFTER_MONTH) };
    const { expenses } = await fetchQuickExpenses(range, deps);
    if (!deps.fetch) keptExpenses = { at: Date.now(), from, expenses };
    return expenses;
  } catch (error) {
    // The names can still say something, and the page is of use without any suggestion.
    if (!(error instanceof QuickError)) throw error;
    return [];
  }
}

const netOf = ({ assignments }: QuickExpense) =>
  assignments.reduce((sum, { netCents }) => sum + netCents, 0);
