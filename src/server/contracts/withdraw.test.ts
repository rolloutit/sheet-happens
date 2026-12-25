// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import type { ContractTx } from "./db";
import { withdrawContract } from "./documents";

/** The order as it was read, while a parallel request has already changed it. */
function changedMeanwhile(status: "DRAFT" | "DOWNLOADED") {
  const contractDocument = {
    findFirst: async () => ({
      ...{ id: "order-1", type: "SUBCONTRACTOR_ORDER", status },
      ...{ projectAssignmentId: "assignment-1", effectiveFrom: new Date("2027-02-01") },
    }),
    updateMany: vi.fn(async () => ({ count: 0 })),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  };
  const auditLog = { create: vi.fn() };
  return {
    contractDocument,
    auditLog,
    tx: { contractDocument, auditLog } as unknown as ContractTx,
  };
}

describe("withdrawing an order", () => {
  it.each(["DRAFT", "DOWNLOADED"] as const)(
    "leaves one alone that is no longer %s",
    async (status) => {
      const { contractDocument, auditLog, tx } = changedMeanwhile(status);
      await expect(withdrawContract("order-1", { actorMemberId: "a" }, { tx })).rejects.toThrow(
        "wrong_status",
      );
      const { updateMany, deleteMany } = contractDocument;
      const [change] = [...updateMany.mock.calls, ...deleteMany.mock.calls] as unknown[][];
      expect(change![0]).toMatchObject({ where: { id: "order-1", status } });
      expect(auditLog.create).not.toHaveBeenCalled();
    },
  );
});
