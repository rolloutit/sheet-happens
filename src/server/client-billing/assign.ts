import { prisma } from "@/src/server/db/client";
import { assignMemberToProject, type AssignMemberToProjectInput } from "@/src/server/projects";

import { setClientRate, type SetClientRateInput } from "./client-rates";
import type { ClientBillingTx } from "./values";

type AssignmentsDb = NonNullable<NonNullable<Parameters<typeof assignMemberToProject>[1]>["db"]>;

/**
 * Assigns someone together with what the client pays for them. One transaction: a refused rate must
 * not leave behind an assignment the admin believes was never made.
 */
export async function assignMemberWithClientRate(
  input: AssignMemberToProjectInput,
  clientRate: Omit<SetClientRateInput, "projectAssignmentId">,
  deps: { db?: Pick<typeof prisma, "$transaction"> } = {},
) {
  const db = deps.db ?? prisma;

  return db.$transaction(async (tx) => {
    const joined = {
      $transaction: <T>(work: (inner: ClientBillingTx) => Promise<T>) => work(tx),
    } as unknown as AssignmentsDb;
    const { assignmentId } = await assignMemberToProject(input, { db: joined });
    await setClientRate(
      tx,
      { ...clientRate, projectAssignmentId: assignmentId },
      { actorMemberId: input.actorMemberId, requestMetadata: input.requestMetadata },
    );
    return { assignmentId };
  });
}
