import type { ObjectStorage } from "@/src/server/storage";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import type { QuickDeps } from "@/src/server/quick/client";

export type ContractTx = Prisma.TransactionClient;

export type ActorContext = {
  actorMemberId: string;
  requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
};

/** `tx` joins a transaction that is already open, which is how the tests leave nothing behind. */
export type ContractDeps = {
  tx?: ContractTx;
  now?: Date;
  /** Where the payslip is that the details of an employee are read from. */
  storage?: Pick<ObjectStorage, "getObject">;
  quick?: QuickDeps;
};

export function inTransaction<T>(deps: ContractDeps, work: (tx: ContractTx) => Promise<T>) {
  return deps.tx ? work(deps.tx) : prisma.$transaction(work);
}

export function toIsoDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function fromIsoDay(day: string) {
  return new Date(`${day}T00:00:00.000Z`);
}

export async function audit(
  tx: ContractTx,
  actor: ActorContext,
  entry: {
    action: string;
    targetType: string;
    targetId: string;
    before?: Prisma.InputJsonValue;
    after?: Prisma.InputJsonValue;
  },
) {
  await tx.auditLog.create({
    data: { actorMemberId: actor.actorMemberId, ...entry, ...actor.requestMetadata },
  });
}
