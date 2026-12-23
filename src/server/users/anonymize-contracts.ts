import type { Prisma } from "@/src/server/db/generated/client";

/**
 * Drafts and the contractor's business data are only good for making the next order. Finished and
 * signed orders are records: they stay for five years after the contract ended, with the name in them.
 */
export async function anonymizeContracts(tx: Prisma.TransactionClient, memberId: string) {
  await tx.contractorProfile.deleteMany({ where: { memberId } });
  await tx.contractDocument.deleteMany({ where: { memberId, status: "DRAFT" } });
}

export function countKeptContracts(tx: Prisma.TransactionClient, memberId: string) {
  return tx.contractDocument.count({ where: { memberId, status: { not: "DRAFT" } } });
}
