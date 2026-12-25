import type { Prisma } from "@/src/server/db/generated/client";

/**
 * Drafts, a contractor's business data and an employee's identifiers are only good for making the
 * next document. Finished and signed ones are records: they stay for five years after the contract
 * ended, with the name in them.
 */
export async function anonymizeContracts(tx: Prisma.TransactionClient, memberId: string) {
  await tx.contractorProfile.deleteMany({ where: { memberId } });
  await tx.employeeLegalProfile.deleteMany({ where: { memberId } });
  // Holds the name as QUiCK spells it.
  await tx.quickMemberPairing.deleteMany({ where: { memberId } });
  // The amounts are part of the pay history, a note is free text about a person.
  await tx.baseSalaryPeriod.updateMany({ where: { memberId }, data: { note: null } });
  await tx.contractDocument.deleteMany({ where: { memberId, status: "DRAFT" } });
}

export function countKeptContracts(tx: Prisma.TransactionClient, memberId: string) {
  return tx.contractDocument.count({ where: { memberId, status: { not: "DRAFT" } } });
}
