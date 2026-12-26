import { shiftDateValue } from "@/src/lib/leave-days";
import { roundMoney } from "@/src/server/cost-split/rounding";
import type { InvoiceDays } from "@/src/server/invoices/invoice-dates";
import { normalizeTypography } from "@/src/server/invoices/invoice-number";
import { hasAmount } from "@/src/server/invoices/invoice-text";

import type { QuickExpenseDetail } from "./client";
import { fromCents } from "./compare";
import { QuickError } from "./errors";
import type { WantedInvoice } from "./invoice-lines";
import type { QuickExpenseChange } from "./writer";

/**
 * What QUiCK did not read from an invoice we uploaded, filled in from the accepted invoice. An amount
 * that is there stays: it was read by QUiCK or entered by somebody. So does a day, unless it was misread.
 */

/** The VAT rates of the countries around are all in here. */
const HIGHEST_VAT_PERCENT = 27;

/** Whether nothing stands on any line. One with a part of the amounts is somebody's unfinished work. */
export const hasNoAmount = ({ lines }: QuickExpenseDetail) =>
  lines.every(({ netCents }) => netCents === null || netCents === 0);

/**
 * The item as if QUiCK had read the amounts: the net is what the invoice says, which is the accepted one
 * give or take the rounding, and the VAT is what the rate on the item makes of it. QUiCK takes that rate
 * over from the partner's last invoice, so the total has to stand on this one too.
 */
export function withAmounts(
  expense: QuickExpenseDetail,
  { shares, currencyCode, roundingCents }: WantedInvoice,
  text: string,
): QuickExpenseDetail {
  const [first] = expense.lines;
  const percent = first?.vatPercent ?? null;
  const hasOneRate = expense.lines.every(({ vatId }) => vatId !== null && vatId === first?.vatId);
  if (percent === null || !hasOneRate || expense.currencyCode === null) {
    throw new QuickError("details_missing");
  }

  const accepted = roundMoney(
    shares.reduce((sum, { cents }) => sum + cents, 0),
    currencyCode,
  );
  const vatOf = (net: number, rate: number) => roundMoney((net * rate) / 100, currencyCode);
  const plain = normalizeTypography(text);
  const isOnInvoice = (cents: number) => hasAmount(plain, fromCents(cents), currencyCode);
  const unit = currencyCode === "HUF" ? 100 : 1;
  const steps = Math.floor(roundingCents / unit);
  const hasTotalOf = (net: number) => isOnInvoice(net + vatOf(net, percent));
  // The VAT may be rounded in another place too, so the total alone does not tell another net.
  const near = () =>
    Array.from({ length: 2 * steps + 1 }, (_, index) => accepted + (index - steps) * unit).filter(
      (net) => hasTotalOf(net) && isOnInvoice(net),
    );
  const [net, ...others] = hasTotalOf(accepted) ? [accepted] : near();
  if (net === undefined || others.length > 0) throw new QuickError("details_missing");
  // Without VAT the total is the net, which stands on an invoice with VAT as well.
  const hasHiddenVat =
    percent === 0 &&
    Array.from({ length: HIGHEST_VAT_PERCENT }, (_, index) => index + 1).some((rate) =>
      isOnInvoice(net + vatOf(net, rate)),
    );
  if (hasHiddenVat) throw new QuickError("details_missing");

  return {
    ...expense,
    lines: expense.lines.map((line, index) => ({
      ...line,
      ...(index === 0
        ? { netCents: net, vatCents: vatOf(net, percent) }
        : { netCents: 0, vatCents: 0 }),
    })),
  };
}

export const lacksDays = ({ issuedOn, fulfilledOn, dueOn }: QuickExpenseDetail) =>
  issuedOn === null || fulfilledOn === null || dueOn === null;

/** What is entered for an invoice that does not say when to pay, from the day of issue. */
const DEFAULT_TERM_DAYS = 15;

/**
 * The days to write. QUiCK sometimes swaps the day and the month, or enters one day of the invoice as all
 * three. With `correct`, such a day gives way to what the invoice clearly says. One the invoice does not
 * say is replaced only when it cannot be right, is the same as another one that was misread, or all three
 * are the same: then QUiCK had only one to enter.
 */
export function planDays(
  expense: QuickExpenseDetail,
  days: InvoiceDays,
  /** Null leaves what is there. Otherwise when the work began, and by when the invoice was issued. */
  correct: { since: string; uploadedOn: string } | null = null,
): QuickExpenseChange {
  const { issuedOn: issued, fulfilledOn: fulfilled, dueOn: due } = expense;
  const isOneDay = issued !== null && issued === fulfilled && issued === due;
  const misread = new Set<string>();
  const plan = (there: string | null, own: string | null, isWrong: (day: string) => boolean) => {
    if (own === null || there === own) return null;
    if (there === null) return own;
    if (!correct || !(misread.has(there) || isWrong(there))) return null;
    misread.add(there);
    return own;
  };

  const issuedOn = plan(expense.issuedOn, days.issuedOn, () => true);
  // While QUiCK shows another day of issue, nothing is counted from ours.
  const isSureOfIssue = issuedOn !== null || expense.issuedOn === days.issuedOn;
  const byDefault =
    days.hasNoTerm && days.issuedOn && isSureOfIssue
      ? shiftDateValue(days.issuedOn, DEFAULT_TERM_DAYS)
      : null;
  const dueOn = plan(
    expense.dueOn,
    days.dueOn ?? byDefault,
    (day) => days.dueOn !== null || isOneDay || day < days.issuedOn!,
  );
  // Work that goes on may count as done on the day it is to be paid.
  const latest = [correct?.uploadedOn ?? "", dueOn ?? expense.dueOn ?? ""].sort().at(-1)!;
  const performedOn = plan(
    expense.fulfilledOn,
    days.performedOn,
    (day) => days.isPerformanceSaid || isOneDay || day < correct!.since || day > latest,
  );
  return {
    // QUiCK shows it as `issued_at`, and takes it under this name.
    ...(issuedOn && { created_at: noonOf(issuedOn) }),
    ...(performedOn && { fulfilled_at: noonOf(performedOn) }),
    ...(dueOn && { due_at: noonOf(dueOn) }),
  };
}

/**
 * The day whose rate an invoice in another currency needs: that of the work. Null when it needs none, has
 * one, or its day is not known.
 */
export function rateDayOf(expense: QuickExpenseDetail, performedOn: string | null) {
  const { currencyCode, hasExchangeRate } = expense;
  if (currencyCode === null || currencyCode === "HUF" || hasExchangeRate) return null;
  return expense.fulfilledOn ?? performedOn;
}

/** The same day in Budapest and in UTC. */
export const noonOf = (day: string) => `${day}T12:00:00Z`;
