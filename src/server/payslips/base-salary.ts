import { fragmentsOfPayslip, readAmountCents, type ExpectedPayslip } from "./payslip-amount";
import { extractPdfTextItems } from "./pdf-text";

/**
 * The contracted monthly salary on a payslip ("Besorolási bér (Ft/hó):"). It is not the gross of the
 * month: that has bonuses in it, and less when somebody was sick. Pay data: only
 * `src/server/salaries/payslip-salaries.ts` calls it, which shows it to an admin to be confirmed
 * (`src/server/salaries/access.test.ts` checks it).
 */

const BASE_LABEL = "besorolási bér (ft/hó):";
/** What was paid of it in the month, holidays included and bonuses not. */
const REGULAR_LABEL = "rendszeres jövedelem:";

export type PayslipBaseSalary = {
  cents: number;
  /** Nothing was paid of it, so the person may be on unpaid leave. */
  isUnpaid: boolean;
};

/** Null when it cannot be read, or the page is of another person or month. */
export async function readPayslipBaseSalary(
  bytes: Uint8Array,
  expected: ExpectedPayslip,
): Promise<PayslipBaseSalary | null> {
  try {
    const fragments = fragmentsOfPayslip(await extractPdfTextItems(bytes), expected);
    const cents = fragments && readAmountCents(fragments, BASE_LABEL);
    return cents ? { cents, isUnpaid: readAmountCents(fragments, REGULAR_LABEL) === 0 } : null;
  } catch {
    return null;
  }
}
