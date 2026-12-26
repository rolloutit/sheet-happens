import { isValidIdentifier, type ContractFieldKey } from "@/src/lib/contracts";
import { payslipNameMatchesMember } from "@/src/server/payslips/leave-statement";
import { readPayslipParties } from "@/src/server/payslips/payslip-parties";
import { extractPdfTextItems } from "@/src/server/payslips/pdf-text";
import { getObjectStorage } from "@/src/server/storage";

import { toIsoDay, type ContractDeps, type ContractTx } from "./db";
import type { ContractDetailsInput } from "./details";

/** What the header of a payslip can say. */
export const PAYSLIP_FIELDS: readonly ContractFieldKey[] = [
  "company.legalName",
  "company.seat",
  "company.taxNumber",
  "employee.legalName",
  "employee.address",
  "employee.taxIdentifier",
];

/**
 * The details on the employee's latest payslip, for the form to offer: an admin sees them before
 * anything is saved. A payslip that cannot be read, or that is somebody else's, offers nothing.
 */
export async function suggestFromPayslip(
  tx: ContractTx,
  memberId: string,
  deps: Pick<ContractDeps, "storage"> = {},
): Promise<{ month: string; fields: ContractDetailsInput } | null> {
  const payslip = await tx.payslip.findFirst({
    where: {
      employeeMemberId: memberId,
      status: "AVAILABLE",
      document: { status: "AVAILABLE", deletedAt: null },
    },
    orderBy: { periodStart: "desc" },
    select: {
      periodStart: true,
      document: { select: { storageBucket: true, storageKey: true } },
      employee: { select: { displayName: true, firstName: true, lastName: true } },
    },
  });
  if (!payslip) return null;

  try {
    const { body } = await (deps.storage ?? getObjectStorage()).getObject({
      bucket: payslip.document.storageBucket,
      key: payslip.document.storageKey,
    });
    const parties = readPayslipParties(await extractPdfTextItems(new Uint8Array(body)));
    if (!parties || !payslipNameMatchesMember(parties.employee.name, payslip.employee)) return null;

    const { employee, employer } = parties;
    return {
      month: toIsoDay(payslip.periodStart),
      fields: {
        "employee.legalName": employee.name,
        ...(employee.address ? { "employee.address": employee.address } : {}),
        ...(isValidIdentifier("taxIdentifier", employee.taxIdentifier)
          ? { "employee.taxIdentifier": employee.taxIdentifier }
          : {}),
        ...(employer
          ? { "company.legalName": employer.name, "company.taxNumber": employer.taxNumber }
          : {}),
        ...(employer?.seat ? { "company.seat": employer.seat } : {}),
      },
    };
  } catch (error) {
    // The name only: a message could quote the page.
    console.error(
      "[contracts] payslip header not read",
      error instanceof Error ? error.name : "unknown",
    );
    return null;
  }
}
