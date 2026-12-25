import { invoiceNumberKey } from "@/src/server/invoices/invoice-number";

import type { QuickExpense } from "./client";
import { nameKey } from "./names";

/** Invoices are often entered weeks later, with a fulfilment date after the month. */
export const DAYS_AFTER_MONTH = 62;

/** How a calculated split stands against what is in QUiCK. */
export type QuickComparison =
  | "matches"
  | "differs"
  /** Nothing with that partner and number was found around the month. */
  | "not_found"
  /** The person is not paired with a partner. */
  | "no_partner"
  /** A project or the rest has no cost type yet. */
  | "incomplete"
  /** No invoice has been uploaded for the timesheet. */
  | "no_invoice"
  /** The same invoice covers another month too, so its amount cannot be this month's. */
  | "shared_invoice"
  | "other_currency"
  /** QUiCK could not be asked. */
  | "not_checked";

export type QuickPreviewLine = {
  /** Null for a project, or a rest, without a cost type. */
  costType: { name: string; state: "known" | "pending" | "missing" } | null;
  projects: { projectId: string; projectName: string; minutes: number }[];
  /** The part of a salary that is on no project is in here. */
  isRest: boolean;
  /** Null while the amount to divide is not known. */
  calculated: string | null;
  /** Null when there is nothing in QUiCK to compare with. */
  booked: string | null;
};

type CostType = { id: string; name: string; quickId: number | null; missing: boolean };
export type CalculatedPart = {
  costType: CostType | null;
  project: QuickPreviewLine["projects"][number] | null;
  cents: number | null;
};
export type Booked = { currencyCode: string | null; assignments: QuickExpense["assignments"] };

/** `2611` for November 2026. */
export const monthCode = (month: string) => month.slice(2).replace("-", "");

/**
 * The initials in the number of a payslip, which is booked under them and the month, like `AE2611`. Null
 * for any other number. A SZÉP card top-up of the same month has the same form, and is not one.
 */
export function payslipInitials(invoiceNumber: string, month: string): string | null {
  const number = invoiceNumber.normalize("NFC").replace(/\s/g, "");
  const code = monthCode(month);
  const initials = number.slice(0, -code.length);
  const isOne =
    number.endsWith(code) && /^\p{L}+$/u.test(initials) && !nameKey(number).startsWith("szep");
  return isOne ? initials.toLocaleUpperCase("hu") : null;
}

/** The payslips of one person and month. */
export function findPayslip(
  expenses: readonly QuickExpense[],
  partnerId: number,
  month: string,
): Booked | null {
  return joined(
    expenses.filter(
      (expense) =>
        expense.partnerId === partnerId &&
        // One without amounts is only uploaded, and would be a salary of nothing.
        expense.assignments.some(({ netCents }) => netCents !== 0) &&
        payslipInitials(expense.invoiceNumber, month) !== null,
    ),
  );
}

export function findInvoice(
  expenses: readonly QuickExpense[],
  partnerId: number,
  invoiceNumber: string,
  /** The item an admin said is this invoice, whatever number is on it. */
  confirmedId: number | null = null,
): Booked | null {
  const key = invoiceNumberKey(invoiceNumber);
  return joined(
    expenses.filter(
      (expense) =>
        expense.id === confirmedId ||
        (expense.partnerId === partnerId && invoiceNumberKey(expense.invoiceNumber) === key),
    ),
  );
}

function joined(found: readonly QuickExpense[]): Booked | null {
  if (found.length === 0) return null;
  const currencies = new Set(found.map(({ currencyCode }) => currencyCode));
  return {
    currencyCode: currencies.size === 1 ? found[0]!.currencyCode : null,
    assignments: found.flatMap(({ assignments }) => assignments),
  };
}

export const bookedCents = (booked: Booked) =>
  booked.assignments.reduce((sum, { netCents }) => sum + netCents, 0);

/** By hand every line is rounded on its own, and hours sometimes to the quarter. */
export const splitTolerance = (partCount: number, totalCents: number) =>
  Math.max(100 * Math.max(1, partCount), Math.abs(totalCents) * 0.0001);

/** One line for each cost type, with what was calculated for it and what is booked on it. */
export function buildLines({
  parts,
  booked,
  costTypes,
  costTypeNames,
}: {
  parts: readonly CalculatedPart[];
  booked: Booked | null;
  costTypes: readonly CostType[];
  /** What QUiCK calls the types that are not in our list. */
  costTypeNames: ReadonlyMap<number, string>;
}): { lines: QuickPreviewLine[]; agrees: boolean; isComplete: boolean } {
  type Line = Omit<QuickPreviewLine, "calculated" | "booked"> & {
    calculated: number | null;
    booked: number;
  };
  const lines = new Map<string, Line>();
  const lineOf = (key: string, costType: QuickPreviewLine["costType"]) => {
    const known = lines.get(key);
    if (known) return known;
    const line: Line = { costType, projects: [], isRest: false, calculated: 0, booked: 0 };
    lines.set(key, line);
    return line;
  };

  for (const { costType, project, cents } of parts) {
    // What has no cost type yet is never added up with another one.
    const key = costType?.id ?? `none:${project?.projectId ?? "rest"}`;
    const line = lineOf(key, costType && { name: costType.name, state: stateOf(costType) });
    if (project) line.projects.push(project);
    else line.isRest = true;
    line.calculated = line.calculated === null || cents === null ? null : line.calculated + cents;
  }
  for (const { costTypeId, netCents } of booked?.assignments ?? []) {
    const known = costTypes.find(({ quickId }) => quickId !== null && quickId === costTypeId);
    const name = known?.name ?? costTypeNames.get(costTypeId ?? -1);
    const line = known
      ? lineOf(known.id, { name: known.name, state: stateOf(known) })
      : lineOf(`quick:${costTypeId}`, name ? { name, state: "known" } : null);
    line.booked += netCents;
  }

  const all = [...lines.values()];
  const total = booked ? bookedCents(booked) : 0;
  const tolerance = splitTolerance(parts.length, total);
  return {
    lines: all
      .sort((left, right) => (right.calculated ?? 0) - (left.calculated ?? 0))
      .map((line) => ({
        ...line,
        calculated: line.calculated === null ? null : fromCents(line.calculated),
        booked: booked ? fromCents(line.booked) : null,
      })),
    isComplete: parts.every(({ costType, cents }) => costType !== null || cents === 0),
    agrees: all.every(
      ({ calculated, booked: amount }) =>
        calculated !== null && Math.abs(calculated - amount) <= tolerance,
    ),
  };
}

const stateOf = ({ quickId, missing }: CostType) =>
  quickId === null ? "pending" : missing ? "missing" : "known";
export const fromCents = (cents: number) => (cents / 100).toFixed(2);
