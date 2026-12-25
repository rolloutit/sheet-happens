import { prisma } from "@/src/server/db/client";

import { SETTINGS_ID } from "./cost-types";

/** Where the part of somebody's salary goes that is on no project. */
export type RestTarget = {
  /** Null while neither a type of their own nor a general one is set. */
  costType: { id: string; name: string } | null;
  /** The project, when the type stands for that one only. */
  projectId: string | null;
};

type RestTargetDb = Pick<
  typeof prisma,
  "quickSettings" | "quickMemberPairing" | "quickCostType" | "project"
>;

/** An internal project without a type of its own is on the shared internal one. */
export const costTypeIdOf = (
  project: { isInternal: boolean; quickPairing: { costTypeId: string } | null },
  settings: { internalCostTypeId: string | null } | null,
) =>
  project.quickPairing?.costTypeId ??
  (project.isInternal ? (settings?.internalCostTypeId ?? null) : null);

/** Somebody's own type for the rest of their salary, or else the general one. */
export const restCostTypeIdOf = (
  pairing: { restCostTypeId: string | null } | null | undefined,
  settings: { salaryCostTypeId: string | null } | null,
) => pairing?.restCostTypeId ?? settings?.salaryCostTypeId ?? null;

/** Only from the pairing kept here: QUiCK is not asked, and nothing about pay is in it. */
export async function getRestTargets(
  db: RestTargetDb = prisma,
): Promise<(memberId: string) => RestTarget> {
  const [settings, members, costTypes, projects] = await Promise.all([
    db.quickSettings.findUnique({ where: { id: SETTINGS_ID } }),
    db.quickMemberPairing.findMany({ select: { memberId: true, restCostTypeId: true } }),
    db.quickCostType.findMany({ select: { id: true, name: true } }),
    db.project.findMany({
      where: { deletedAt: null, OR: [{ quickPairing: { isNot: null } }, { isInternal: true }] },
      select: { id: true, isInternal: true, quickPairing: { select: { costTypeId: true } } },
    }),
  ]);
  const own = new Map(members.map((pairing) => [pairing.memberId, pairing]));

  return (memberId) => {
    const id = restCostTypeIdOf(own.get(memberId), settings);
    const costType = costTypes.find((type) => type.id === id) ?? null;
    if (!costType) return { costType: null, projectId: null };
    const onIt = projects.filter((project) => costTypeIdOf(project, settings) === costType.id);
    return { costType, projectId: onIt.length === 1 ? onIt[0]!.id : null };
  };
}
