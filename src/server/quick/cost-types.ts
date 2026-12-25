import type { Prisma } from "@/src/server/db/generated/client";
import { prisma } from "@/src/server/db/client";

import { fetchQuickCostTypes, type QuickDeps } from "./client";
import { QuickError } from "./errors";
import { nameKey } from "./names";

export type QuickTx = Prisma.TransactionClient;
export type QuickActor = {
  /** Null for the queue, which nobody started by hand. */
  actorMemberId: string | null;
  requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
};
/** One from the list, or a new one by name. */
export type CostTypeChoice = { id: string } | { name: string };

export const SETTINGS_ID = "system";
export const QUEUE: QuickActor = { actorMemberId: null };
const NAME_LENGTH = 100;

/** Every write goes through here, one after the other: the lock is the settings row. */
export function writeQuick<T>(work: (tx: QuickTx) => Promise<T>) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO quick_settings (id, updated_at) VALUES (${SETTINGS_ID}, now())
      ON CONFLICT (id) DO NOTHING`;
    await tx.$queryRaw`SELECT id FROM quick_settings WHERE id = ${SETTINGS_ID} FOR UPDATE`;
    return work(tx);
  });
}

/**
 * Fetches the cost types and keeps the list. A type that was to be created and exists there by now
 * becomes that one, so what was paired with it stays paired. One that is gone is only marked.
 */
export async function syncQuickCostTypes(
  actor: QuickActor,
  deps: QuickDeps & { now?: Date } = {},
): Promise<{ count: number }> {
  const startedAt = new Date();
  const remote = await fetchQuickCostTypes(deps);
  // An empty answer is a wrong company or a fault, and would mark every pairing as gone.
  if (remote.length === 0) throw new QuickError("invalid_response");
  const now = deps.now ?? new Date();

  await writeQuick(async (tx) => {
    const known = await tx.quickCostType.findMany();
    const byQuickId = new Map(known.map((type) => [type.quickId, type]));
    const pending = new Map(
      known.filter(({ quickId }) => quickId === null).map((type) => [type.pendingKey, type]),
    );

    let changed = 0;
    for (const { id: quickId, name: fullName } of remote) {
      const name = fullName.trim().slice(0, NAME_LENGTH);
      const same = byQuickId.get(quickId);
      const adopted = same ? undefined : pending.get(nameKey(name));
      if (same && same.name === name && same.missingSince === null) continue;
      changed += 1;
      if (same) {
        await tx.quickCostType.update({
          where: { id: same.id },
          data: { name, missingSince: null },
        });
      } else if (adopted) {
        pending.delete(adopted.pendingKey);
        await tx.quickCostType.update({
          where: { id: adopted.id },
          data: { name, quickId, pendingKey: null },
        });
      } else {
        await tx.quickCostType.create({ data: { name, quickId } });
      }
    }
    const gone = await tx.quickCostType.updateMany({
      where: {
        quickId: { not: null, notIn: remote.map(({ id }) => id) },
        missingSince: null,
        // The queue may have created one there since the list was read.
        updatedAt: { lt: startedAt },
      },
      data: { missingSince: now },
    });
    await tx.quickSettings.update({
      where: { id: SETTINGS_ID },
      data: { costTypesSyncedAt: now },
    });
    // The pairing page fetches whenever it is opened, and that alone is nothing to look up later.
    if (changed + gone.count === 0) return;
    await auditQuick(tx, actor, {
      ...{ action: "quick_cost_types.fetched", targetType: "quick_pairing", targetId: SETTINGS_ID },
      after: { count: remote.length },
    });
  });
  return { count: remote.length };
}

/** The type that was chosen. A new name is only written down here, and nothing goes to QUiCK. */
export async function resolveCostType(tx: QuickTx, choice: CostTypeChoice, actor: QuickActor) {
  if ("id" in choice) {
    const type = await tx.quickCostType.findUnique({ where: { id: choice.id } });
    if (!type) throw new QuickError("unknown_cost_type");
    return type;
  }

  const name = choice.name.replace(/\s+/g, " ").trim();
  if (!name || name.length > NAME_LENGTH) throw new QuickError("invalid_name");
  const key = nameKey(name);
  const known = (await tx.quickCostType.findMany({ where: { missingSince: null } })).find(
    (type) => nameKey(type.name) === key,
  );
  if (known) return known;
  return tx.quickCostType.create({
    data: { name, pendingKey: key, createdByMemberId: actor.actorMemberId },
  });
}

/** Test projects leave nothing behind: a type to be created goes with the last thing it was for. */
export async function removeUnusedPendingTypes(tx: QuickTx) {
  await tx.quickCostType.deleteMany({
    where: {
      quickId: null,
      ...{ projects: { none: {} }, restOfMembers: { none: {} } },
      ...{ salaryOfSettings: { none: {} }, internalOfSettings: { none: {} } },
      payslipShares: { none: {} },
    },
  });
}

export async function auditQuick(
  tx: QuickTx,
  actor: QuickActor,
  entry: Pick<
    Prisma.AuditLogUncheckedCreateInput,
    "action" | "targetType" | "targetId" | "before" | "after"
  >,
) {
  await tx.auditLog.create({
    data: { actorMemberId: actor.actorMemberId, ...entry, ...actor.requestMetadata },
  });
}
