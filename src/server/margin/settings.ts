import { isSupportedCurrencyCode } from "@/src/lib/member-preferences";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";

import { MarginError } from "./errors";

/** The currency everything is converted to. */
export const MARGIN_CURRENCY = "HUF";

type ActorContext = {
  actorMemberId: string;
  requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
};
type Tx = Prisma.TransactionClient;
type Deps = { db?: Pick<typeof prisma, "$transaction"> };

/** From this month on, until the next one. */
export type EmployerContribution = { id: string; month: string; percent: string };
export type ExchangeRateInput = {
  month: string;
  currencyCode: string;
  /** Forints for one unit. Empty takes the rate back out. */
  hufRate: string;
};

export async function listEmployerContributions(
  deps: { db?: Pick<typeof prisma, "employerContributionRate"> } = {},
): Promise<EmployerContribution[]> {
  const rates = await (deps.db ?? prisma).employerContributionRate.findMany({
    orderBy: { validFrom: "asc" },
    select: { id: true, validFrom: true, percent: true },
  });
  return rates.map(({ id, validFrom, percent }) => ({
    ...{ id, month: toMonth(validFrom), percent: percent.toString() },
  }));
}

export async function setEmployerContribution(
  input: { month: string; percent: string },
  actor: ActorContext,
  deps: Deps = {},
) {
  const validFrom = parseMonth(input.month);
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(input.percent) || Number(input.percent) > 100) {
    throw new MarginError("invalid_percent");
  }
  const percent = Number(input.percent).toFixed(2);

  await (deps.db ?? prisma).$transaction(async (tx) => {
    const known = await tx.employerContributionRate.findUnique({ where: { validFrom } });
    if (known && Number(known.percent) === Number(percent)) return;
    const saved = await tx.employerContributionRate.upsert({
      where: { validFrom },
      create: { validFrom, percent, createdByMemberId: actor.actorMemberId },
      update: { percent },
      select: { id: true },
    });
    await audit(tx, actor, {
      action: known ? "employer_contribution.updated" : "employer_contribution.created",
      targetType: "employer_contribution",
      targetId: saved.id,
      ...(known ? { before: { month: input.month, percent: known.percent.toString() } } : {}),
      after: { month: input.month, percent },
    });
  });
}

export async function removeEmployerContribution(id: string, actor: ActorContext, deps: Deps = {}) {
  await (deps.db ?? prisma).$transaction(async (tx) => {
    const known = await tx.employerContributionRate.findUnique({ where: { id } });
    if (!known) throw new MarginError("not_found");
    const { count } = await tx.employerContributionRate.deleteMany({ where: { id } });
    if (count === 0) throw new MarginError("not_found");
    await audit(tx, actor, {
      action: "employer_contribution.deleted",
      targetType: "employer_contribution",
      targetId: id,
      before: { month: toMonth(known.validFrom), percent: known.percent.toString() },
    });
  });
}

/** Saves the rates of several months at once: all of them or none. */
export async function saveExchangeRates(
  inputs: readonly ExchangeRateInput[],
  actor: ActorContext,
  deps: Deps = {},
) {
  const rates = inputs.map(({ month, currencyCode, hufRate }) => {
    if (!isSupportedCurrencyCode(currencyCode) || currencyCode === MARGIN_CURRENCY) {
      throw new MarginError("invalid_rate");
    }
    if (hufRate !== "" && !(/^\d{1,8}(\.\d{1,4})?$/.test(hufRate) && Number(hufRate) > 0)) {
      throw new MarginError("invalid_rate");
    }
    return { month, date: parseMonth(month), currencyCode, hufRate };
  });

  await (deps.db ?? prisma).$transaction(async (tx) => {
    for (const { month, date, currencyCode, hufRate } of rates) {
      const where = { month_currencyCode: { month: date, currencyCode } };
      const known = await tx.monthlyExchangeRate.findUnique({ where });
      const before = known ? { month, currencyCode, hufRate: known.hufRate.toString() } : undefined;

      if (hufRate === "") {
        if (!known) continue;
        await tx.monthlyExchangeRate.deleteMany({ where: { id: known.id } });
        await audit(tx, actor, {
          ...{ action: "exchange_rate.deleted", targetType: "exchange_rate", targetId: known.id },
          before,
        });
        continue;
      }
      if (known && Number(known.hufRate) === Number(hufRate)) continue;
      const saved = await tx.monthlyExchangeRate.upsert({
        where,
        create: { month: date, currencyCode, hufRate, updatedByMemberId: actor.actorMemberId },
        update: { hufRate, updatedByMemberId: actor.actorMemberId },
        select: { id: true },
      });
      await audit(tx, actor, {
        action: known ? "exchange_rate.updated" : "exchange_rate.created",
        ...{ targetType: "exchange_rate", targetId: saved.id, before },
        after: { month, currencyCode, hufRate },
      });
    }
  });
}

async function audit(
  tx: Tx,
  actor: ActorContext,
  entry: Pick<
    Prisma.AuditLogUncheckedCreateInput,
    "action" | "targetType" | "targetId" | "before" | "after"
  >,
) {
  await tx.auditLog.create({
    data: { actorMemberId: actor.actorMemberId, ...entry, ...actor.requestMetadata },
  });
}

function parseMonth(month: string) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw new MarginError("invalid_month");
  return new Date(`${month}-01T00:00:00.000Z`);
}

export function toMonth(date: Date) {
  return date.toISOString().slice(0, 7);
}
