import {
  fragmentsOfPayslip,
  readAmountCents,
  type ExpectedPayslip,
  type PayslipOwner,
} from "./payslip-amount";
import { extractPdfTextItems, type PdfTextItem } from "./pdf-text";

/**
 * The gross salary on a payslip ("Összes járandóság:"), found by geometry like the leave figures. Pay
 * data: only `src/server/quick` calls it, which shows it to an admin to be confirmed
 * (`src/server/quick/access.test.ts` checks it). So whatever is not clear is null, never a guess.
 */

export type { PayslipOwner };

const GROSS_LABEL = "összes járandóság:";

/** The gross in cents. Null when it cannot be read, or the page is of another person or month. */
export async function readPayslipGross(
  bytes: Uint8Array,
  expected: ExpectedPayslip,
): Promise<number | null> {
  try {
    return parsePayslipGross(await extractPdfTextItems(bytes), expected);
  } catch {
    return null;
  }
}

export function parsePayslipGross(
  items: readonly PdfTextItem[],
  expected: ExpectedPayslip,
): number | null {
  const fragments = fragmentsOfPayslip(items, expected);
  return (fragments && readAmountCents(fragments, GROSS_LABEL)) || null;
}
