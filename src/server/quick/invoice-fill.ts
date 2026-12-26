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
 * What QUiCK did not read from an invoice we uploaded, filled in from the accepted invoice. Only what is
 * empty: a value that is there was read by QUiCK or entered by somebody.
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

export function planDays(expense: QuickExpenseDetail, days: InvoiceDays): QuickExpenseChange {
  const change: QuickExpenseChange = {};
  // QUiCK shows it as `issued_at`, and takes it under this name.
  if (expense.issuedOn === null && days.issuedOn) change.created_at = noonOf(days.issuedOn);
  if (expense.fulfilledOn === null && days.performedOn) {
    change.fulfilled_at = noonOf(days.performedOn);
  }
  // QUiCK sometimes swaps the day and the month. Then the item stays incomplete, and somebody looks at it.
  const isSureOfIssue = expense.issuedOn === null || expense.issuedOn === days.issuedOn;
  const dueOn =
    days.dueOn ??
    (days.hasNoTerm && days.issuedOn && isSureOfIssue
      ? shiftDateValue(days.issuedOn, DEFAULT_TERM_DAYS)
      : null);
  if (expense.dueOn === null && dueOn) change.due_at = noonOf(dueOn);
  return change;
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
