import { roundMoney } from "@/src/server/cost-split/rounding";
import { invoiceNumberKey } from "@/src/server/invoices/invoice-number";

import type { QuickExpenseDetail, QuickExpenseLine } from "./client";
import { fromCents, splitTolerance } from "./compare";
import { QuickError } from "./errors";
import type { QuickExpenseChange } from "./writer";

/** What a cost type gets of an invoice, by the hours. */
export type InvoiceShare = {
  /** QUiCK's id. Null for a type that is still to be created there. */
  quickId: number | null;
  cents: number;
};
export type WantedInvoice = {
  partnerId: number;
  invoiceNumber: string;
  currencyCode: string;
  shares: readonly InvoiceShare[];
  /** How far the invoice may be from the timesheet when only the rounding differs. */
  roundingCents: number;
};

/** What was submitted for one project at one rate. */
export type SubmittedHours = {
  entries: number;
  minutes: number;
  hourlyRateCents: number;
  cents: number;
};

/**
 * How far an invoice can be from the timesheet only because it rounds in another place. The timesheet
 * rounds the amount of every entry. An invoice has the hours of a project in one row, to two decimals:
 * 65 minutes are 1.08 or 1.09 hours, which is at most two thirds of a hundredth off, and nothing when the
 * minutes can be divided by three.
 */
export function roundingOf(hours: readonly SubmittedHours[], currencyCode: string) {
  const halfUnit = currencyCode === "HUF" ? 50 : 0.5;
  return Math.ceil(
    hours.reduce((total, { entries, minutes, hourlyRateCents, cents }) => {
      const byEntry = Math.min(Math.abs(cents - (minutes * hourlyRateCents) / 60), entries / 2);
      const byRow = minutes % 3 === 0 ? 0 : hourlyRateCents / 150;
      return total + byEntry + byRow + halfUnit;
    }, 0),
  );
}

/** Whether the item is divided like this already, give or take what rounding by hand does. */
export function isDividedLike(
  expense: QuickExpenseDetail,
  shares: readonly InvoiceShare[],
  /** What its total may differ by, which is then in its parts too. */
  roundingCents = 0,
) {
  const left = new Map<number | null, number>();
  const add = (type: number | null, cents: number) => left.set(type, (left.get(type) ?? 0) + cents);
  if (shares.some(({ quickId }) => quickId === null)) return false;
  for (const { costTypeId, netCents } of expense.lines) add(costTypeId, netCents ?? 0);
  for (const { quickId, cents } of shares) add(quickId, -cents);
  const net = sum(expense.lines.map((line) => line.netCents));
  const tolerance = splitTolerance(shares.length, net) + roundingCents;
  return [...left.values()].every((cents) => Math.abs(cents) <= tolerance);
}

/** QUiCK reads a file some minutes after it got it, and what is written before that may be lost. */
export const READING_TIME_MS = 20 * 60_000;

/** A line may be empty when the amount was entered on another one. The total is compared anyway. */
export const isRead = ({ lines }: QuickExpenseDetail) =>
  lines.some(({ netCents }) => netCents !== null && netCents !== 0);

/**
 * What to change on the item so that it is divided by the hours. Null when nothing is.
 *
 * Its totals stay what they are in QUiCK, the VAT included: only how they are divided is ours. When they
 * are not the timesheet's, or the item is not clearly this invoice, a person has to look at it.
 */
export function planInvoiceChange(
  expense: QuickExpenseDetail,
  wanted: WantedInvoice,
  {
    /** An admin said that it is this invoice, so another number or partner on it is left as it is. */
    isConfirmed = false,
    /** Its amounts are not in QUiCK yet, so its lines are to be written in any case. */
    isFilledIn = false,
  } = {},
): QuickExpenseChange | null {
  if (!isRead(expense)) throw new QuickError("not_read_yet");
  const { lines } = expense;
  const hasNumber = expense.invoiceNumber.trim() !== "";
  if (
    !isConfirmed &&
    ((expense.partnerId !== null && expense.partnerId !== wanted.partnerId) ||
      (hasNumber &&
        invoiceNumberKey(expense.invoiceNumber) !== invoiceNumberKey(wanted.invoiceNumber)))
  ) {
    throw new QuickError("details_differ", expense.id);
  }

  const net = sum(lines.map(({ netCents }) => netCents));
  const expected = sum(wanted.shares.map(({ cents }) => cents));
  const allowed = Math.max(wanted.currencyCode === "HUF" ? 100 : 5, wanted.roundingCents);
  const isSameAmount = Math.abs(net - expected) <= allowed;
  if (expense.currencyCode !== wanted.currencyCode || !isSameAmount) {
    // With the item, the admin can take a wrong answer back.
    throw new QuickError("amount_differs", isConfirmed ? expense.id : null);
  }

  const change: QuickExpenseChange = {
    ...(expense.partnerId === null ? { partner: wanted.partnerId } : {}),
    ...(hasNumber ? {} : { invoice_number: wanted.invoiceNumber }),
  };
  if (isFilledIn || !isDividedLike(expense, wanted.shares, wanted.roundingCents)) {
    change.assignments = divide(lines, net, wanted);
  }
  return Object.keys(change).length > 0 ? change : null;
}

function divide(lines: readonly QuickExpenseLine[], net: number, wanted: WantedInvoice) {
  // Which part has which rate is not something the hours can tell.
  if (new Set(lines.map(({ vatId }) => vatId)).size > 1) throw new QuickError("mixed_vat");
  const vatId = lines[0]!.vatId;
  const vat = lines.some(({ netCents, vatCents }) => netCents !== null && vatCents === null)
    ? null
    : sum(lines.map(({ vatCents }) => vatCents));

  const shares = [...wanted.shares]
    .filter(({ cents }) => cents !== 0)
    .sort((left, right) => right.cents - left.cents);
  const all = sum(shares.map(({ cents }) => cents));
  const spare = [...lines];
  const take = (matches: (line: QuickExpenseLine) => boolean) => {
    const index = spare.findIndex(matches);
    return index < 0 ? undefined : spare.splice(index, 1)[0];
  };
  // A line keeps its type if it can. The others are used up before a new one is added, because a line
  // may carry what the bookkeeper set on it.
  const kept = shares.map(({ quickId }) => take(({ costTypeId }) => costTypeId === quickId));
  const sameTags = commonTags(lines);

  let soFar = 0;
  /** Rounded on the running sum, so the parts add up to the total. */
  const partOf = (total: number, from: number, to: number) => {
    const upTo = (cents: number) =>
      cents === all ? total : roundMoney((total * cents) / all, wanted.currencyCode);
    return upTo(to) - upTo(from);
  };
  return shares.map(({ quickId, cents }, index) => {
    if (quickId === null) throw new QuickError("unknown_cost_type");
    const [from, to] = [soFar, (soFar += cents)];
    const line = kept[index] ?? take(() => true);
    const netPart = partOf(net, from, to);
    const vatPart = vat === null ? null : partOf(vat, from, to);
    return {
      ...(line ? { id: line.id } : sameTags.length > 0 ? { tags: sameTags } : {}),
      ...{ expense_type: quickId, net_amount: fromCents(netPart) },
      ...(vatPart === null
        ? {}
        : { vat_amount: fromCents(vatPart), gross_amount: fromCents(netPart + vatPart) }),
      ...(vatId === null ? {} : { vat: vatId }),
    };
  });
}

/** What every line is tagged with, for a new line next to them. Nothing when they differ. */
export function commonTags(lines: readonly QuickExpenseLine[]): number[] {
  const tags = lines.map(({ tagIds }) => [...tagIds].sort((a, b) => a - b));
  return new Set(tags.map(String)).size === 1 ? tags[0]! : [];
}

const sum = (amounts: readonly (number | null)[]) =>
  amounts.reduce<number>((total, cents) => total + (cents ?? 0), 0);
