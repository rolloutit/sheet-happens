import {
  buildFragments,
  findLabels,
  payslipNameMatchesMember,
  readName,
  readPeriod,
  VALUE_BASELINE,
  VALUE_MAX_DISTANCE,
} from "./leave-statement";
import { extractPdfTextItems, type PdfTextItem } from "./pdf-text";

/**
 * The gross salary on a payslip ("Összes járandóság:"), found by geometry like the leave figures. Pay
 * data: only `src/server/quick` calls it, which shows it to an admin to be confirmed
 * (`src/server/quick/access.test.ts` checks it). So whatever is not clear is null, never a guess.
 */

const GROSS_LABEL = "összes járandóság:";
/** "654 321", "654.321", "654321,00", each with or without "Ft". */
const MONEY_PATTERN = /^(\d{1,3}(?:[ .]\d{3})+|\d+)(?:,(\d{2}))?(?: ?(?:Ft|HUF))?$/i;

export type PayslipOwner = { displayName: string; firstName: string; lastName: string };

/** The gross in cents. Null when it cannot be read, or the page is of another person or month. */
export async function readPayslipGross(
  bytes: Uint8Array,
  expected: { owner: PayslipOwner; month: string },
): Promise<number | null> {
  try {
    return parsePayslipGross(await extractPdfTextItems(bytes), expected);
  } catch {
    return null;
  }
}

export function parsePayslipGross(
  items: readonly PdfTextItem[],
  { owner, month }: { owner: PayslipOwner; month: string },
): number | null {
  const fragments = buildFragments(items);
  const period = readPeriod(fragments);
  const name = readName(fragments);
  if (!period || `${period.year}-${String(period.month).padStart(2, "0")}` !== month) return null;
  if (!name || !payslipNameMatchesMember(name, owner)) return null;

  const [label, ...others] = findLabels(fragments, GROSS_LABEL);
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
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
}
