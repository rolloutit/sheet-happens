import {
  buildFragments,
  findLabels,
  payslipNameMatchesMember,
  readName,
  readPeriod,
  VALUE_BASELINE,
  VALUE_MAX_DISTANCE,
  type Fragment,
} from "./leave-statement";
import type { PdfTextItem } from "./pdf-text";

/** How the amounts on a payslip are read. What is not clear is null, never a guess. */

export type PayslipOwner = { displayName: string; firstName: string; lastName: string };
/** Whose payslip it has to be, and of which month, like `2026-11`. */
export type ExpectedPayslip = { owner: PayslipOwner; month: string };

/** "654 321", "654.321", "654321,00", each with or without "Ft". */
const MONEY_PATTERN = /^(\d{1,3}(?:[ .]\d{3})+|\d+)(?:,(\d{2}))?(?: ?(?:Ft|HUF))?$/i;

/** The text of the page. Null when it is of another person or month. */
export function fragmentsOfPayslip(
  items: readonly PdfTextItem[],
  { owner, month }: ExpectedPayslip,
): Fragment[] | null {
  const fragments = buildFragments(items);
  const period = readPeriod(fragments);
  const name = readName(fragments);
  if (!period || `${period.year}-${String(period.month).padStart(2, "0")}` !== month) return null;
  return name && payslipNameMatchesMember(name, owner) ? fragments : null;
}

/** The amount to the right of a label, in cents. Null when the label is not there exactly once. */
export function readAmountCents(fragments: readonly Fragment[], text: string): number | null {
  const [label, ...others] = findLabels(fragments, text);
  if (!label || others.length > 0) return null;
  const [value] = fragments
    .filter(
      (fragment) =>
        fragment !== label &&
        Math.abs(fragment.y - label.y) <= VALUE_BASELINE &&
        fragment.x >= label.end - 1 &&
        fragment.x - label.end <= VALUE_MAX_DISTANCE,
    )
    .sort((left, right) => left.x - right.x);
  const match = value && MONEY_PATTERN.exec(value.text);
  if (!match) return null;
  const cents = Number(match[1]!.replace(/[ .]/g, "")) * 100 + Number(match[2] ?? 0);
  return Number.isSafeInteger(cents) ? cents : null;
}
