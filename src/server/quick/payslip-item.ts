import type { QuickExpenseDetail, QuickExpenseLine, QuickPayslipItem } from "./client";
import { fromCents, payslipInitials } from "./compare";
import { QuickError } from "./errors";
import { commonTags, isDividedLike, isRead, type InvoiceShare } from "./invoice-lines";
import { nameKey } from "./names";
import type { QuickItemOrigin } from "./sends";
import type { QuickExpenseChange } from "./writer";

/** A payslip as an admin approved it. */
export type WantedPayslip = {
  partnerId: number;
  /** Like `2026-11`. */
  month: string;
  currencyCode: string;
  /** They add up to the gross salary. */
  shares: readonly InvoiceShare[];
};
/** What the item of a new payslip is filled in from. */
export type PayslipTemplate = {
  invoiceNumber: string;
  /** Null when no earlier payslip says what they are. */
  currencyId: number | null;
  vatId: number | null;
  tagIds: readonly number[];
};

/** QUiCK reads a file some minutes after it got it, and what is written before that may be lost. */
const READING_TIME_MS = 20 * 60_000;
const ONE_FORINT = 100;

/** Family name first, each part of it, and one given name: `KME` for Eleonóra Anna Kovács-Minta. */
export function initialsOf({ firstName, lastName }: { firstName: string; lastName: string }) {
  const wordsOf = (name: string) =>
    name.split(/[^\p{L}.]+/u).filter((word) => word && !word.endsWith("."));
  return [...wordsOf(lastName), ...wordsOf(firstName).slice(0, 1)]
    .map((word) => [...word.normalize("NFC")][0]!.toLocaleUpperCase("hu"))
    .join("");
}

const wordsOfName = (name: string) => nameKey(name).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether a file is this person's payslip, as far as its name says. Too careful on purpose. */
function mayBePayslipOf(filename: string, name: string, otherNames: readonly string[]) {
  const file = nameKey(filename);
  const names = (person: string) => {
    const words = wordsOfName(person);
    return words.length > 1 && words.every((word) => file.includes(word));
  };
  if (names(name)) return true;
  return /berjegyz|payslip|fizetesi.?jegyz/.test(file) && !otherNames.some(names);
}

/**
 * The one item that is this payslip. Null when it is not there, so that it may be uploaded. Anything
 * that may be it and is not clearly so is for a person: QUiCK cannot delete a second one.
 */
export function pickPayslipItem(
  items: readonly QuickPayslipItem[],
  wanted: {
    partnerId: number;
    month: string;
    grossCents: number;
    initials: string;
    memberName: string;
    /** Everybody else, and who they are in QUiCK. */
    others: readonly { memberName: string; partnerId: number | null }[];
    /** What was uploaded from here for somebody else. */
    ownUploadIds: ReadonlySet<number>;
  },
): number | null {
  const { partnerId, month } = wanted;
  const own = items.filter(
    (item) => item.partnerId === partnerId && payslipInitials(item.invoiceNumber, month) !== null,
  );
  const counted = own.filter(({ isExcluded }) => !isExcluded);
  if (counted.length > 1) throw new QuickError("several_items");
  const match = counted[0] ?? own[0];
  if (match) return match.id;

  const otherPartners = new Set(wanted.others.map((other) => other.partnerId));
  const otherNames = wanted.others.map(({ memberName }) => memberName);
  const isUnclear = items.some((item) => {
    if (wanted.ownUploadIds.has(item.id)) return false;
    const hasNumber = item.invoiceNumber.trim() !== "";
    if (item.partnerId === partnerId) return !hasNumber;
    const initials = payslipInitials(item.invoiceNumber, month);
    const isSameNumber = initials !== null && nameKey(initials) === nameKey(wanted.initials);
    if (item.partnerId === null) {
      return (
        isSameNumber || (!hasNumber && mayBePayslipOf(item.filename, wanted.memberName, otherNames))
      );
    }
    // Two people may have the same initials. A partner nobody here is paired with may be a second
    // one of the same person.
    return (
      isSameNumber &&
      !otherPartners.has(item.partnerId) &&
      Math.abs(item.netCents - wanted.grossCents) <= ONE_FORINT
    );
  });
  if (isUnclear) throw new QuickError("details_differ");
  return null;
}

/**
 * What to change on the item so that it is the payslip as it was approved. Null when nothing is.
 *
 * On our own upload everything is ours: QUiCK may have read the net pay from the file, or another
 * number. On an item somebody else entered only what is missing is filled in, and the total has to be
 * the approved gross salary already.
 */
export function planPayslipChange(
  expense: QuickExpenseDetail,
  wanted: WantedPayslip,
  template: PayslipTemplate,
  { isOwnUpload, uploadedMsAgo }: QuickItemOrigin,
): QuickExpenseChange | null {
  const isEmpty = expense.lines.every(({ netCents }) => netCents === null || netCents === 0);
  const isBeingRead = isOwnUpload && isEmpty && uploadedMsAgo < READING_TIME_MS;
  if (isBeingRead || !expense.isEditable) throw new QuickError("not_read_yet");

  const hasNumber = payslipInitials(expense.invoiceNumber, wanted.month) !== null;
  const gross = sum(wanted.shares.map(({ cents }) => cents));
  if (!isOwnUpload) {
    const isOther =
      (expense.partnerId !== null && expense.partnerId !== wanted.partnerId) ||
      (expense.invoiceNumber.trim() !== "" && !hasNumber);
    if (isOther) throw new QuickError("details_differ");
    const hasOtherAmount =
      Math.abs(sum(expense.lines.map(({ netCents }) => netCents)) - gross) > ONE_FORINT ||
      expense.lines.some(({ vatCents }) => (vatCents ?? 0) !== 0);
    if (!isEmpty && hasOtherAmount) throw new QuickError("amount_differs");
  }
  const isOtherCurrency = expense.currencyCode !== wanted.currencyCode;
  if (isOtherCurrency && expense.currencyCode !== null && !isOwnUpload) {
    throw new QuickError("amount_differs");
  }
  // Without an earlier payslip nothing says which id the forint has.
  if (isOtherCurrency && template.currencyId === null) throw new QuickError("amount_differs");

  const change: QuickExpenseChange = {};
  if (expense.partnerId !== wanted.partnerId) change.partner = wanted.partnerId;
  if (!hasNumber) change.invoice_number = template.invoiceNumber;
  if (isOtherCurrency) change.currency = template.currencyId!;
  const { fulfilledOn, dueOn } = datesOf(wanted.month);
  const isToSet = (now: string | null, own: string) => (isOwnUpload ? now !== own : now === null);
  if (isToSet(expense.fulfilledOn, fulfilledOn)) change.fulfilled_at = noonOf(fulfilledOn);
  if (isToSet(expense.dueOn, dueOn)) change.due_at = noonOf(dueOn);
  if (isToSet(expense.paymentMethod, "transfer")) change.payment_method = "transfer";
  if (isOwnUpload && expense.tagIds.length === 0 && template.tagIds.length > 0) {
    change.tags = [...template.tagIds];
  }
  if (!isBookedLike(expense, wanted)) {
    change.assignments = linesOf(expense.lines, wanted.shares, template.vatId);
  }
  return Object.keys(change).length > 0 ? change : null;
}

/** Whether each cost type has its share, and there is no VAT on it. */
export const isBookedLike = (expense: QuickExpenseDetail, { shares }: WantedPayslip) =>
  isRead(expense) &&
  isDividedLike(expense, shares) &&
  expense.lines.every(({ vatCents }) => (vatCents ?? 0) === 0);

/** What has to be true of the item after the write. The days are not checked: they may be shifted. */
export const isDone = (expense: QuickExpenseDetail, wanted: WantedPayslip) =>
  isBookedLike(expense, wanted) &&
  expense.partnerId === wanted.partnerId &&
  expense.currencyCode === wanted.currencyCode &&
  payslipInitials(expense.invoiceNumber, wanted.month) !== null;

/** Paid on the last day of the month, and due on the tenth of the next one, as payslips are entered. */
function datesOf(month: string) {
  const [year, number] = month.split("-").map(Number) as [number, number];
  const dayOf = (date: number) => new Date(date).toISOString().slice(0, 10);
  return {
    fulfilledOn: dayOf(Date.UTC(year, number, 0)),
    dueOn: dayOf(Date.UTC(year, number, 10)),
  };
}

/** The same day in Budapest and in UTC. */
const noonOf = (day: string) => `${day}T12:00:00Z`;

/** One line for each cost type. A line keeps its type if it can, and the others are used up first. */
function linesOf(
  lines: readonly QuickExpenseLine[],
  shares: readonly InvoiceShare[],
  templateVatId: number | null,
): QuickExpenseChange["assignments"] {
  const spare = [...lines];
  const take = (index: number) => (index < 0 ? undefined : spare.splice(index, 1)[0]);
  const ordered = [...shares].sort((left, right) => right.cents - left.cents);
  const kept = ordered.map(({ quickId }) =>
    take(spare.findIndex(({ costTypeId }) => costTypeId === quickId)),
  );
  const tags = commonTags(lines);
  return ordered.map(({ quickId, cents }, index) => {
    if (quickId === null) throw new QuickError("unknown_cost_type");
    const line = kept[index] ?? take(spare.length - 1);
    const vatId = templateVatId ?? line?.vatId ?? lines[0]?.vatId ?? null;
    return {
      ...(line ? { id: line.id } : tags.length > 0 ? { tags } : {}),
      expense_type: quickId,
      ...{ net_amount: fromCents(cents), vat_amount: "0.00", gross_amount: fromCents(cents) },
      ...(vatId === null ? {} : { vat: vatId }),
    };
  });
}

const sum = (amounts: readonly (number | null)[]) =>
  amounts.reduce<number>((total, cents) => total + (cents ?? 0), 0);
