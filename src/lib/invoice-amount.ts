/** The general Hungarian VAT rate, the only one that applies to the work contractors invoice here. */
export const INVOICE_VAT_PERCENT = 27;

/**
 * `gross`: the amount typed at upload is the timesheet's net total with VAT added. The invoice is
 * right, only the other one of its two totals was typed in.
 */
export type InvoiceAmountMatch = "net" | "gross" | "different" | "currency";

/** Compares the amount typed at an invoice upload with the timesheet's total, which is always net. */
export function matchInvoiceAmount(
  timesheet: { amount: string; currencyCode: string },
  invoice: { amount: string; currencyCode: string },
): InvoiceAmountMatch {
  if (timesheet.currencyCode !== invoice.currencyCode) return "currency";

  const net = toCents(timesheet.amount);
  const typed = toCents(invoice.amount);
  if (typed === net) return "net";

  // An invoice in forints rounds the net amount and the VAT to whole forints, any other to cents.
  const rounding = timesheet.currencyCode === "HUF" ? 100 : 1;
  const invoicedNet = Math.round(net / rounding) * rounding;
  const gross = (invoicedNet * (100 + INVOICE_VAT_PERCENT)) / 100;
  return net > 0 && Math.abs(typed - gross) < rounding ? "gross" : "different";
}

function toCents(amount: string) {
  return Math.round(Number(amount) * 100);
}
