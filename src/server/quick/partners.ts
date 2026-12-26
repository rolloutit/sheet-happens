import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";

import {
  fetchQuickPartners,
  isQuickConfigured,
  type QuickDeps,
  type QuickListedPartner,
} from "./client";
import { QuickError } from "./errors";

const PARTNERS_KEPT_MS = 10 * 60 * 1000;
/** Somebody is waiting for a form, which is of use without QUiCK too. */
const ANSWER_WITHIN_MS = 8_000;
let keptPartners: { at: number; partners: QuickListedPartner[] } | null = null;

/** Asked for once in ten minutes, and kept in memory only: most of them are nobody's we know. */
export async function listPartners(deps: QuickDeps) {
  if (deps.fetch) return fetchQuickPartners(deps);
  if (!keptPartners || Date.now() - keptPartners.at > PARTNERS_KEPT_MS) {
    keptPartners = { at: Date.now(), partners: await fetchQuickPartners(deps) };
  }
  return keptPartners.partners;
}

export type PartnerBusiness = { name: string; address: string | null; taxNumber: string | null };

/**
 * The business somebody is paired with, as QUiCK knows it. While QUiCK does not answer, only the name
 * that was kept with the pairing. Null without a partner, and for one that is only a client of ours,
 * which was chosen by mistake.
 */
export async function getPairedBusiness(
  memberId: string,
  deps: QuickDeps & { db?: Pick<Prisma.TransactionClient, "quickMemberPairing"> } = {},
): Promise<PartnerBusiness | null> {
  if (!isQuickConfigured(deps.env)) return null;
  const paired = await (deps.db ?? prisma).quickMemberPairing.findUnique({
    where: { memberId },
    select: { partnerId: true, partnerName: true },
  });
  if (paired?.partnerId == null) return null;

  const listed = await answerInTime(listPartners(deps));
  const partner = listed?.find(({ id }) => id === paired.partnerId);
  if (partner?.isClient) return null;
  if (partner) {
    const { name, address, taxNumber } = partner;
    return { name, address, taxNumber };
  }
  return paired.partnerName ? { name: paired.partnerName, address: null, taxNumber: null } : null;
}

async function answerInTime<T>(answer: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ANSWER_WITHIN_MS);
  });
  const known = answer.catch((error: unknown) => {
    if (error instanceof QuickError) return null;
    throw error;
  });
  try {
    return await Promise.race([known, late]);
  } finally {
    clearTimeout(timer);
  }
}
