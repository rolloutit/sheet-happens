import { prisma } from "@/src/server/db/client";

import type { QuickDeps } from "./client";
import {
  auditQuick,
  QUEUE,
  resolveCostType,
  SETTINGS_ID,
  syncQuickCostTypes,
  writeQuick,
  type QuickActor,
} from "./cost-types";
import { QuickError } from "./errors";
import { nameKey, resembles } from "./names";
import { costTypeIdOf } from "./rest-targets";

/** Where the hours of a project go. */
export type PlannedCostType = {
  /** Null for one that does not exist yet, not even here. */
  costTypeId: string | null;
  /** Of the cost type, which is the project's own for a new one. */
  name: string;
  isPaired: boolean;
};

/**
 * The cost type of each project, without changing any pairing. A client project nobody has paired is a
 * new one: it gets a type of its own name. Unless something in QUiCK has a similar name: then a person
 * says which one it is, because a second type for the same client is hard to undo.
 */
export async function planCostTypes(
  projectIds: readonly string[],
  deps: QuickDeps,
  actor: QuickActor = QUEUE,
): Promise<Map<string, PlannedCostType>> {
  const [projects, settings] = await Promise.all([
    prisma.project.findMany({
      where: { id: { in: [...projectIds] } },
      select: {
        ...{ id: true, name: true, isInternal: true },
        quickPairing: { select: { costTypeId: true } },
      },
    }),
    prisma.quickSettings.findUnique({ where: { id: SETTINGS_ID } }),
  ]);
  const paired = projects.map((project) => ({
    ...project,
    costTypeId: costTypeIdOf(project, settings),
  }));
  const unpaired = paired.filter(({ costTypeId }) => costTypeId === null);
  if (unpaired.some(({ isInternal }) => isInternal)) throw new QuickError("project_unpaired");
  // Whether a name is new can only be told from the list as it is now.
  if (unpaired.length > 0) await syncQuickCostTypes(actor, deps);

  const types = await prisma.quickCostType.findMany({
    where: {
      OR: [
        { missingSince: null },
        { id: { in: paired.flatMap(({ costTypeId }) => costTypeId ?? []) } },
      ],
    },
    select: { id: true, name: true, missingSince: true },
  });
  const usable = types.filter(({ missingSince }) => missingSince === null);
  return new Map(
    paired.map(({ id, name, costTypeId }): [string, PlannedCostType] => {
      if (costTypeId !== null) {
        const type = types.find((own) => own.id === costTypeId);
        return [id, { costTypeId, name: type?.name ?? name, isPaired: true }];
      }
      const same = usable.find((type) => nameKey(type.name) === nameKey(name));
      if (same) return [id, { costTypeId: same.id, name: same.name, isPaired: false }];
      const others = unpaired.filter((project) => project.id !== id);
      if ([...usable, ...others].some((other) => resembles(other.name, name))) {
        throw new QuickError("project_unpaired");
      }
      return [id, { costTypeId: null, name: name.replace(/\s+/g, " ").trim(), isPaired: false }];
    }),
  );
}

/**
 * The same, and pairs the new ones. A type to be created is only written down here: QUiCK gets it with
 * the first cost on it.
 */
export async function costTypesOf(
  projectIds: readonly string[],
  deps: QuickDeps,
  actor: QuickActor = QUEUE,
): Promise<Map<string, string>> {
  const planned = await planCostTypes(projectIds, deps, actor);
  const unpaired = [...planned].filter(([, { isPaired }]) => !isPaired);
  if (unpaired.length > 0) {
    await writeQuick(async (tx) => {
      for (const [projectId, { name }] of unpaired) {
        // An admin may have paired it a moment ago.
        if (await tx.quickProjectPairing.findUnique({ where: { projectId } })) continue;
        const { id: costTypeId, name: costType } = await resolveCostType(tx, { name }, actor);
        await tx.quickProjectPairing.create({
          data: { projectId, costTypeId, updatedByMemberId: actor.actorMemberId },
        });
        await auditQuick(tx, actor, {
          ...{
            action: "quick_pairing.project_changed",
            targetType: "project",
            targetId: projectId,
          },
          ...{ before: { costType: null }, after: { costType } },
        });
      }
    });
  }
  const now = unpaired.length > 0 ? await planCostTypes(projectIds, deps, actor) : planned;
  return new Map([...now].map(([projectId, { costTypeId }]) => [projectId, costTypeId!]));
}
