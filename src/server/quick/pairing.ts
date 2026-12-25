import { prisma } from "@/src/server/db/client";
import { parseDateOnly } from "@/src/server/time-tracking/dates";

import {
  fetchQuickPartners,
  isQuickConfigured,
  type QuickDeps,
  type QuickListedPartner,
  type QuickPartner,
} from "./client";
import {
  auditQuick,
  removeUnusedPendingTypes,
  resolveCostType,
  writeQuick,
  type CostTypeChoice,
  type QuickActor,
  type QuickTx,
} from "./cost-types";
import { QuickError, type QuickErrorCode } from "./errors";
import { suggestByName } from "./names";
import { suggestPartners, type QuickPartnerSuggestion } from "./partner-suggestions";

export type QuickCostTypeOption = {
  id: string;
  name: string;
  /** `pending`: still to be created in QUiCK. `missing`: QUiCK no longer lists it. */
  state: "known" | "pending" | "missing";
};
export type QuickProjectRow = {
  projectId: string;
  projectName: string;
  projectColorToken: string;
  isInternal: boolean;
  costTypeId: string | null;
  /** A cost type of the same name, for a project that has none. */
  suggestedCostTypeId: string | null;
};
export type QuickMemberRow = {
  memberId: string;
  memberName: string;
  isEmployee: boolean;
  partner: QuickPartner | null;
  /** The partner is only a client of ours, so it was chosen by mistake. */
  isPartnerClient: boolean;
  suggestion: QuickPartnerSuggestion | null;
  restCostTypeId: string | null;
};
export type QuickPairing = {
  isConfigured: boolean;
  costTypesSyncedAt: string | null;
  costTypes: QuickCostTypeOption[];
  salaryCostTypeId: string | null;
  internalCostTypeId: string | null;
  projects: QuickProjectRow[];
  members: QuickMemberRow[];
  /** Without the clients. Null while QUiCK cannot be asked; `partnersError` says why. */
  partners: QuickPartner[] | null;
  partnersError: QuickErrorCode | null;
};

/** What to change. A left out key stays as it is, a null takes the pairing out. */
export type QuickPairingChanges = {
  projects?: { projectId: string; costType: CostTypeChoice | null }[];
  members?: {
    memberId: string;
    partnerId?: number | null;
    /** `partnerId` is only a suggestion, for as long as this is still the saved partner. */
    suggestedOver?: number | null;
    restCostType?: CostTypeChoice | null;
  }[];
  settings?: {
    salaryCostType?: CostTypeChoice | null;
    internalCostType?: CostTypeChoice | null;
  };
};

const PARTNERS_KEPT_MS = 10 * 60 * 1000;
let keptPartners: { at: number; partners: QuickListedPartner[] } | null = null;

/** Asked for once in ten minutes, and kept in memory only: most of them are nobody's we know. */
async function listPartners(deps: QuickDeps) {
  if (deps.fetch) return fetchQuickPartners(deps);
  if (!keptPartners || Date.now() - keptPartners.at > PARTNERS_KEPT_MS) {
    keptPartners = { at: Date.now(), partners: await fetchQuickPartners(deps) };
  }
  return keptPartners.partners;
}

/** Everything the pairing page shows: what may still appear in a month somebody looks at. */
export async function getQuickPairing(today: string, deps: QuickDeps = {}): Promise<QuickPairing> {
  const recently = {
    some: { deletedAt: null, localDate: { gte: parseDateOnly(yearBefore(today)) } },
  };
  const isConfigured = isQuickConfigured(deps.env);
  let partnersError: QuickErrorCode | null = isConfigured ? null : "not_configured";

  const [costTypes, settings, projects, members, listed] = await Promise.all([
    prisma.quickCostType.findMany(),
    prisma.quickSettings.findUnique({ where: { id: "system" } }),
    prisma.project.findMany({
      where: {
        OR: [{ status: "ACTIVE" }, { quickPairing: { isNot: null } }, { timeEntries: recently }],
      },
      select: {
        ...{ id: true, name: true, colorToken: true, isInternal: true },
        quickPairing: { select: { costTypeId: true } },
      },
    }),
    prisma.member.findMany({
      where: { anonymizedAt: null, OR: [{ deletedAt: null }, { timeEntries: recently }] },
      select: {
        ...{ id: true, displayName: true, currentProfile: true },
        quickMemberPairing: {
          select: { partnerId: true, partnerName: true, restCostTypeId: true },
        },
      },
    }),
    isConfigured
      ? listPartners(deps).catch((error: unknown) => {
          if (!(error instanceof QuickError)) throw error;
          partnersError = error.code;
          return null;
        })
      : null,
  ]);

  const options = costTypes
    .map(({ id, name, quickId, missingSince }): QuickCostTypeOption => ({
      ...{ id, name },
      state: quickId === null ? "pending" : missingSince ? "missing" : "known",
    }))
    .sort(byName);
  const usable = options.filter(({ state }) => state !== "missing");

  const clientIds = new Set(listed?.filter(({ isClient }) => isClient).map(({ id }) => id));
  const partners = listed
    ?.filter(({ isClient }) => !isClient)
    .map(({ id, name }) => ({ id, name }));
  const taken = new Set(members.map((member) => member.quickMemberPairing?.partnerId));
  // A row without a partner was saved like that by an admin, who may have declined a suggestion.
  const isOpen = ({ quickMemberPairing: paired }: (typeof members)[number]) =>
    !paired || (paired.partnerId !== null && clientIds.has(paired.partnerId));
  const suggestions = partners
    ? await suggestPartners(
        members.filter(isOpen).map(({ id, displayName, currentProfile }) => ({
          ...{ memberId: id, memberName: displayName },
          isEmployee: currentProfile === "EMPLOYEE",
        })),
        partners.filter(({ id }) => !taken.has(id)),
        ...([today, deps] as const),
      )
    : new Map<string, QuickPartnerSuggestion>();

  return {
    ...{ isConfigured, partnersError, costTypes: options },
    costTypesSyncedAt: settings?.costTypesSyncedAt?.toISOString() ?? null,
    salaryCostTypeId: settings?.salaryCostTypeId ?? null,
    internalCostTypeId: settings?.internalCostTypeId ?? null,
    projects: projects
      .map(({ id, name, colorToken, isInternal, quickPairing }) => ({
        ...{ projectId: id, projectName: name, projectColorToken: colorToken, isInternal },
        costTypeId: quickPairing?.costTypeId ?? null,
        suggestedCostTypeId: quickPairing ? null : (suggestByName(name, usable)?.id ?? null),
      }))
      .sort((left, right) => left.projectName.localeCompare(right.projectName, "hu")),
    members: members
      .map(({ id, displayName, currentProfile, quickMemberPairing: paired }) => {
        const partner =
          paired?.partnerId != null
            ? { id: paired.partnerId, name: paired.partnerName ?? "" }
            : null;
        return {
          ...{ memberId: id, memberName: displayName, partner },
          isEmployee: currentProfile === "EMPLOYEE",
          isPartnerClient: partner !== null && clientIds.has(partner.id),
          suggestion: suggestions.get(id) ?? null,
          restCostTypeId: paired?.restCostTypeId ?? null,
        };
      })
      .sort((left, right) => left.memberName.localeCompare(right.memberName, "hu")),
    partners: partners?.sort(byName) ?? null,
  };
}

/** Saves what changed, all of it or nothing. Only this app's own tables: nothing goes to QUiCK. */
export async function saveQuickPairing(
  changes: QuickPairingChanges,
  actor: QuickActor,
  deps: QuickDeps = {},
) {
  const { projects = [], members = [], settings } = changes;
  // The name is QUiCK's own, never the one the browser sent.
  const partners = members.some(({ partnerId }) => partnerId != null)
    ? new Map(
        (await listPartners(deps))
          .filter(({ isClient }) => !isClient)
          .map((partner) => [partner.id, partner.name]),
      )
    : new Map<number, string>();

  await writeQuick(async (tx) => {
    for (const change of projects) await pairProject(tx, change, actor);
    for (const change of members) await pairMember(tx, change, partners, actor);
    if (settings) await saveSettings(tx, settings, actor);
    await removeUnusedPendingTypes(tx);
  });
}

async function pairProject(
  tx: QuickTx,
  { projectId, costType }: NonNullable<QuickPairingChanges["projects"]>[number],
  actor: QuickActor,
) {
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: { id: true, quickPairing: { select: { costType: { select: named } } } },
  });
  if (!project) throw new QuickError("not_found");
  const before = project.quickPairing?.costType ?? null;
  const after = costType && (await resolveCostType(tx, costType, actor));
  if ((before?.id ?? null) === (after?.id ?? null)) return;

  if (after) {
    const data = { costTypeId: after.id, updatedByMemberId: actor.actorMemberId };
    await tx.quickProjectPairing.upsert({
      ...{ where: { projectId }, create: { projectId, ...data }, update: data },
    });
  } else {
    await tx.quickProjectPairing.delete({ where: { projectId } });
  }
  await auditQuick(tx, actor, {
    ...{ action: "quick_pairing.project_changed", targetType: "project", targetId: projectId },
    ...{ before: { costType: before?.name ?? null }, after: { costType: after?.name ?? null } },
  });
}

async function pairMember(
  tx: QuickTx,
  change: NonNullable<QuickPairingChanges["members"]>[number],
  partners: ReadonlyMap<number, string>,
  actor: QuickActor,
) {
  const { memberId } = change;
  const member = await tx.member.findUnique({
    where: { id: memberId },
    select: {
      anonymizedAt: true,
      quickMemberPairing: { include: { restCostType: { select: named } } },
    },
  });
  if (!member || member.anonymizedAt) throw new QuickError("not_found");
  const known = member.quickMemberPairing;
  const before = {
    partnerId: known?.partnerId ?? null,
    partnerName: known?.partnerName ?? null,
    rest: known?.restCostType ?? null,
  };
  const after = { ...before };
  // Somebody else may have decided since the suggestion was shown, also that there is no partner.
  const isOutdated =
    change.suggestedOver !== undefined &&
    (change.suggestedOver !== before.partnerId ||
      (change.suggestedOver === null && known !== null) ||
      (await tx.quickMemberPairing.count({
        where: { partnerId: change.partnerId, memberId: { not: memberId } },
      })) > 0);
  if (change.partnerId !== undefined && change.partnerId !== before.partnerId && !isOutdated) {
    after.partnerId = change.partnerId;
    after.partnerName = change.partnerId === null ? null : (partners.get(change.partnerId) ?? null);
    if (after.partnerId !== null && after.partnerName === null) {
      throw new QuickError("unknown_partner");
    }
  }
  if (change.restCostType !== undefined) {
    after.rest = change.restCostType && (await resolveCostType(tx, change.restCostType, actor));
  }
  // The row is kept when it is empty: it says that an admin wants no partner here, so none is suggested.
  const isDeclined = change.partnerId === null && !known;
  const isSame = after.partnerId === before.partnerId && after.rest?.id === before.rest?.id;
  if (isSame && !isDeclined) return;

  const data = {
    ...{ partnerId: after.partnerId, partnerName: after.partnerName },
    ...{ restCostTypeId: after.rest?.id ?? null, updatedByMemberId: actor.actorMemberId },
  };
  await tx.quickMemberPairing.upsert({
    ...{ where: { memberId }, create: { memberId, ...data }, update: data },
  });
  // The id of the partner says who was paired without a name in the log.
  const logged = ({ partnerId, rest }: typeof before) => ({
    ...{ partnerId, restCostType: rest?.name ?? null },
  });
  await auditQuick(tx, actor, {
    ...{ action: "quick_pairing.member_changed", targetType: "member", targetId: memberId },
    ...{ before: logged(before), after: logged(after) },
  });
}

async function saveSettings(
  tx: QuickTx,
  changes: NonNullable<QuickPairingChanges["settings"]>,
  actor: QuickActor,
) {
  const known = await tx.quickSettings.findUniqueOrThrow({
    where: { id: "system" },
    select: { salaryCostType: { select: named }, internalCostType: { select: named } },
  });
  const next = { ...known };
  for (const key of ["salaryCostType", "internalCostType"] as const) {
    const choice = changes[key];
    if (choice !== undefined) next[key] = choice && (await resolveCostType(tx, choice, actor));
  }
  if (
    next.salaryCostType?.id === known.salaryCostType?.id &&
    next.internalCostType?.id === known.internalCostType?.id
  ) {
    return;
  }
  await tx.quickSettings.update({
    where: { id: "system" },
    data: {
      salaryCostTypeId: next.salaryCostType?.id ?? null,
      internalCostTypeId: next.internalCostType?.id ?? null,
      updatedByMemberId: actor.actorMemberId,
    },
  });
  const logged = ({ salaryCostType, internalCostType }: typeof known) => ({
    salaryCostType: salaryCostType?.name ?? null,
    internalCostType: internalCostType?.name ?? null,
  });
  await auditQuick(tx, actor, {
    ...{
      action: "quick_pairing.settings_changed",
      targetType: "quick_pairing",
      targetId: "system",
    },
    ...{ before: logged(known), after: logged(next) },
  });
}

const named = { id: true, name: true } as const;
const byName = (left: { name: string }, right: { name: string }) =>
  left.name.localeCompare(right.name, "hu");
const yearBefore = (day: string) => `${Number(day.slice(0, 4)) - 1}${day.slice(4, 7)}-01`;
