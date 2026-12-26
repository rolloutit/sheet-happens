import { getInvoiceParties } from "@/src/server/contracts/invoice-parties";
import { prisma } from "@/src/server/db/client";
import { invoiceNumberKey } from "@/src/server/invoices/invoice-number";

import {
  fetchQuickExpense,
  fetchQuickUploads,
  findQuickExpenses,
  type QuickDeps,
  type QuickExpense,
} from "./client";
import { fromCents } from "./compare";
import { QuickError } from "./errors";
import type { WantedInvoice } from "./invoice-lines";
import { compareFile, sha256Of, type InvoiceIdentity } from "./same-invoice";

/** Comparing the files of one attempt. The rest is done by the next one. */
const COMPARE_BUDGET_MS = 20_000;

export type InvoiceToFind = {
  memberId: string;
  wanted: WantedInvoice;
  /** The first day of its first month: it was not in QUiCK before that. */
  since: string;
  /** What an admin said are other documents. */
  otherExpenseIds: readonly number[];
  /** Our own file. */
  readOwnFile: () => Promise<Uint8Array>;
};

/**
 * The item in QUiCK that is this invoice. Null only when nothing there may be it, because then it is
 * uploaded, and an item cannot be deleted over the API. For anything doubtful it throws, with the item an
 * admin has to decide about.
 */
export async function findInvoiceItem(invoice: InvoiceToFind, deps: QuickDeps) {
  const { partnerId, invoiceNumber, currencyCode, shares, roundingCents } = invoice.wanted;
  const key = invoiceNumberKey(invoiceNumber);
  const cents = shares.reduce((sum, share) => sum + share.cents, 0);
  const allowed = Math.max(100, roundingCents);
  const hasThisAmount = (item: QuickExpense) =>
    item.currencyCode === currencyCode && Math.abs(netOf(item) - cents) <= allowed;

  const decided = new Set(invoice.otherExpenseIds);
  const similar = (await findQuickExpenses(invoiceNumber, deps)).filter(
    ({ id }) => !decided.has(id),
  );
  const own = similar.filter(
    (item) => item.partnerId === partnerId && invoiceNumberKey(item.invoiceNumber) === key,
  );
  if (own.length > 0) return theOne(own, deps);

  const isOther = await knownOthers(invoice, key);
  // Someone else may use the same number. The same amount too, or no partner, may be this very invoice
  // under a wrong name or with another sign in its number.
  for (const item of similar) {
    if (isOther(item) || !(item.partnerId === null || hasThisAmount(item))) continue;
    throw new QuickError("details_differ", item.id);
  }

  const uploads = (await fetchQuickUploads(invoice.since, deps)).filter(
    (item) => !decided.has(item.id) && !isOther(item),
  );
  const isOwn = (item: QuickExpense) => item.partnerId === partnerId;
  // Somebody uploaded it, and QUiCK has not read its number yet.
  const unnumbered = uploads.filter(
    (item) => !item.invoiceNumber.trim() && (isOwn(item) || item.partnerId === null),
  );
  // It is there under a mistyped or misread number. The same amount every month is normal, so the
  // amount alone decides nothing.
  const misnumbered = uploads.filter(
    (item) =>
      item.invoiceNumber.trim() && isOwn(item) && (netOf(item) === 0 || hasThisAmount(item)),
  );
  if (unnumbered.length + misnumbered.length === 0) return null;

  const [parties, file] = await Promise.all([
    getInvoiceParties(invoice.memberId),
    invoice.readOwnFile(),
  ]);
  const identity: InvoiceIdentity = {
    ...{ sha256: sha256Of(file), invoiceNumber, amount: fromCents(cents), currencyCode },
    ...{ buyer: parties.buyer, seller: parties.seller },
  };
  const startedAt = Date.now();
  let isFirst = true;
  const compare = (item: QuickExpense) => {
    if (!isFirst && Date.now() - startedAt > COMPARE_BUDGET_MS) {
      throw new QuickError("still_comparing");
    }
    isFirst = false;
    const hasOtherAmount = netOf(item) !== 0 && !hasThisAmount(item);
    return compareFile(item.id, identity, { hasOtherAmount, deps });
  };

  const same: typeof uploads = [];
  let doubtful: number | null = null;
  for (const item of unnumbered) {
    const verdict = await compare(item);
    if (verdict === "same") same.push(item);
    else if (verdict === "unclear") doubtful ??= item.id;
  }
  if (same.length > 0) return theOne(same, deps);
  // The number in QUiCK is somebody's work, so even a proven one is not simply taken over.
  for (const item of misnumbered) {
    if ((await compare(item)) === "same") throw new QuickError("number_differs", item.id);
    doubtful ??= item.id;
  }
  if (doubtful !== null) throw new QuickError("maybe_there", doubtful);
  return null;
}

/** One that was taken out of the accounting counts only when there is no other. */
async function theOne(items: readonly (QuickExpense & { isExcluded: boolean })[], deps: QuickDeps) {
  const counted = items.filter(({ isExcluded }) => !isExcluded);
  if (counted.length > 1) throw new QuickError("several_items");
  const expense = await fetchQuickExpense((counted[0] ?? items[0]!).id, deps);
  if (!expense) throw new QuickError("unavailable");
  return expense;
}

/** Tells the items that are another document of ours: another invoice of the person, or one sent. */
async function knownOthers({ memberId, wanted }: InvoiceToFind, key: string) {
  const [invoices, sends] = await Promise.all([
    prisma.contractorInvoice.findMany({
      // A rejected one may be this very invoice, uploaded again with its number corrected.
      where: {
        status: { in: ["UPLOADED", "ACCEPTED"] },
        timesheet: { contractorMemberId: memberId },
      },
      select: { invoiceNumber: true },
    }),
    prisma.quickSend.findMany({
      where: {
        expenseId: { not: null },
        NOT: { kind: "INVOICE", memberId, documentKey: key },
      },
      select: { expenseId: true },
    }),
  ]);
  const numbers = new Set(invoices.map(({ invoiceNumber }) => invoiceNumberKey(invoiceNumber)));
  numbers.delete(key);
  const sent = new Set(sends.map(({ expenseId }) => expenseId));
  return (item: QuickExpense) =>
    sent.has(item.id) ||
    (item.partnerId === wanted.partnerId && numbers.has(invoiceNumberKey(item.invoiceNumber)));
}

const netOf = ({ assignments }: QuickExpense) =>
  assignments.reduce((sum, { netCents }) => sum + netCents, 0);
