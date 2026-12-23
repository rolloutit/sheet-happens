import { formatMonthLabel } from "@/src/lib/formatting";
import { supportedLocales } from "@/src/i18n/locales";
import { formatDateOnly, getMonthStartsInRange } from "@/src/server/time-tracking";

/** Creating an `Intl` formatter is slow, and a search labels the same few dozen months over and over. */
const monthLabels = new Map<string, string>();

/** "December 2026" from any day of the month as `YYYY-MM-DD`. */
export function monthLabel(isoDate: string, locale: string): string {
  const month = isoDate.slice(0, 7);
  const key = `${locale}:${month}`;
  const label = monthLabels.get(key) ?? formatMonthLabel(`${month}-01`, locale);
  monthLabels.set(key, label);
  return label;
}

/** `2026-12`, "2026. december" and "December 2026": a month is found in either language. */
export function monthWords(start: Date, end: Date = start): string[] {
  return getMonthStartsInRange(start, end).flatMap((month) => {
    const iso = formatDateOnly(month);
    return [iso.slice(0, 7), ...supportedLocales.map((locale) => monthLabel(iso, locale))];
  });
}

/*
 * Search data rather than copy, like the keywords in `shell-commands.ts`: never shown, and both
 * languages match whichever is active. What a row shows comes from `messages/`.
 */
export const typeWords = {
  accountantExport: "könyvelő jelenlét munkaidő-nyilvántartás accountant attendance export",
  allowance: "szabadságkeret keret szabadság allowance vacation leave",
  assignment: "hozzárendelés assignment",
  declaredHours: "bevallott órák declared hours",
  group: "projektcsoport csoport project group",
  invoice: "számla invoice",
  manual: "súgó kézikönyv útmutató help manual guide",
  payslip: "bérjegyzék bérpapír fizetési papír payslip",
  project: "projekt project",
  rate: "óradíj díj rate",
  reportExport: "riport report pdf export",
  timesheet: "timesheet havi elszámolás",
  vacation: "szabadság szabi leave vacation holiday",
  sick: "betegszabadság táppénz szabadság szabi leave sick",
} as const;

export const timesheetStatusWords = {
  SUBMITTED: "beküldve submitted",
  REJECTED: "elutasítva rejected",
  APPROVED: "jóváhagyva approved",
  INVOICED: "számlázva invoiced",
  INVOICE_REJECTED: "számla elutasítva invoice rejected",
  ACCEPTED: "elfogadva accepted",
  PAID: "kifizetve paid",
} as const;

export const invoiceStatusWords = {
  UPLOADED: "feltöltve uploaded",
  ACCEPTED: "elfogadva accepted",
  REJECTED: "elutasítva rejected",
  REPLACED: "cserélve replaced",
  CANCELLED: "sztornózva cancelled",
  DELETED: "törölve deleted",
} as const;
