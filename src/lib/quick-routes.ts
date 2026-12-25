import type { Route } from "next";

export const QUICK_PREVIEW_PATH = "/admin/reports/quick";
export const QUICK_INVOICES_PATH = "/admin/reports/quick/invoices";
export const QUICK_PAYSLIPS_PATH = "/admin/reports/quick/payslips";
export const QUICK_PAIRING_PATH = "/admin/reports/quick/pairing";

/** The month from the address, if it is one that is over. Otherwise the last one that is. */
export function parseQuickMonth(value: string | string[] | undefined, today: string) {
  const last = lastFinishedMonth(today);
  return typeof value === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value) && value <= last
    ? value
    : last;
}

/** A running month has no payslip and no invoice yet, so there is nothing to divide. */
export function lastFinishedMonth(today: string) {
  const [year, month] = today.split("-").map(Number) as [number, number];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

/** The same page for another month. */
export const quickMonthHref = (
  path: typeof QUICK_PREVIEW_PATH | typeof QUICK_PAYSLIPS_PATH,
  month: string,
) => `${path}?month=${month}` as Route;
