import { isDateValue } from "@/src/lib/date-values";
import { isSupportedCurrencyCode, normalizeCurrencyCode } from "@/src/lib/member-preferences";
import { isAmountInput } from "@/src/lib/rate-amount";
import {
  findPeriodOn,
  findPredecessor,
  planPeriodChange,
  type DatedPeriod,
} from "@/src/lib/rate-periods";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";

import { SalaryError } from "./errors";

type Tx = Prisma.TransactionClient;
export type ActorContext = {
  actorMemberId: string;
  requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
};

export type SalaryPeriod = DatedPeriod & { amount: string; currencyCode: string };

export type SalaryChange = {
  validFrom: string;
  /** Gross, a month. */
  amount: string;
  currencyCode: string;
  /** What was paid until then, when the app does not know it yet. */
  previous: { validFrom: string; amount: string } | null;
};

const periodSelect = {
  orderBy: { validFrom: "asc" },
  select: { id: true, validFrom: true, validTo: true, monthlyAmount: true, currencyCode: true },
} as const satisfies Prisma.Member$baseSalaryPeriodsArgs;

function mapSalaryPeriod(period: {
  id: string;
  validFrom: Date;
  validTo: Date | null;
  monthlyAmount: { toString(): string };
  currencyCode: string;
}): SalaryPeriod {
  return {
    id: period.id,
    validFrom: toIsoDay(period.validFrom),
    validTo: period.validTo ? toIsoDay(period.validTo) : null,
    amount: period.monthlyAmount.toString(),
    currencyCode: period.currencyCode,
  };
}

/** What the salary part of the pay change starts from. */
export async function getSalaryHistory(
  memberId: string,
  deps: { db?: Pick<Tx, "member"> } = {},
): Promise<{ periods: SalaryPeriod[]; employedSince: string | null }> {
  const member = await (deps.db ?? prisma).member.findUnique({
    where: { id: memberId },
    select: {
      baseSalaryPeriods: periodSelect,
      employmentSchedules: { orderBy: { validFrom: "asc" }, take: 1, select: { validFrom: true } },
    },
  });
  const [first] = member?.employmentSchedules ?? [];
  return {
    periods: (member?.baseSalaryPeriods ?? []).map(mapSalaryPeriod),
    employedSince: first ? toIsoDay(first.validFrom) : null,
  };
}

/** The history of several people at once, by member. Someone without a salary has no entry. */
export async function listSalaryPeriods(
  tx: Pick<Tx, "baseSalaryPeriod">,
  memberIds: readonly string[],
) {
  const records = await tx.baseSalaryPeriod.findMany({
    where: { memberId: { in: [...memberIds] } },
    orderBy: { validFrom: "asc" },
    select: { memberId: true, ...periodSelect.select },
  });
  const histories = new Map<string, SalaryPeriod[]>();
  for (const { memberId, ...record } of records) {
    histories.set(memberId, [...(histories.get(memberId) ?? []), mapSalaryPeriod(record)]);
  }
  return histories;
}

/**
 * "From this day the salary is X." It holds until the next change on record. The first change also
 * takes the salary it replaces, because an amendment has to state both.
 */
export async function setBaseSalary(
  tx: Tx,
  input: SalaryChange & {
    memberId: string;
    note?: string | null;
    /** Refuse when there is a salary on record, whatever it is. */
    onlyIfNone?: boolean;
  },
  actor: ActorContext,
) {
  const { memberId, previous } = input;
  const day = parseDay(input.validFrom);
  const next = {
    monthlyAmount: parseAmount(input.amount),
    currencyCode: parseCurrency(input.currencyCode),
    note: input.note?.trim() || null,
  };

  await lockMember(tx, memberId);
  const member = await tx.member.findUnique({
    where: { id: memberId },
    select: { currentProfile: true, deletedAt: true, anonymizedAt: true },
  });
  if (!member || member.deletedAt || member.anonymizedAt) throw new SalaryError("not_found");
  if (member.currentProfile !== "EMPLOYEE") throw new SalaryError("not_an_employee");

  const periods = await readPeriods(tx, memberId);
  if (input.onlyIfNone && periods.length > 0) throw new SalaryError("already_known");
  const same = (period: { amount: string; currencyCode: string }) =>
    period.currencyCode === next.currencyCode &&
    Number(period.amount) === Number(next.monthlyAmount);

  if (previous) {
    if (periods.some((period) => period.validFrom < input.validFrom)) {
      throw new SalaryError("previous_known");
    }
    const earlier = { amount: parseAmount(previous.amount), currencyCode: next.currencyCode };
    const from = parseDay(previous.validFrom);
    if (previous.validFrom >= input.validFrom || same(earlier)) {
      throw new SalaryError("previous_invalid");
    }
    await create(tx, actor, {
      memberId,
      validFrom: from,
      validTo: day,
      monthlyAmount: earlier.amount,
      currencyCode: next.currencyCode,
      note: null,
    });
  }

  const covering = findPeriodOn(periods, input.validFrom);
  if (covering && same(covering)) {
    // Only what came before it was missing.
    if (previous) return;
    throw new SalaryError("unchanged");
  }

  const change = planPeriodChange(periods, input.validFrom);
  if (change.kind === "update") {
    await tx.baseSalaryPeriod.update({ where: { id: change.periodId }, data: next });
    await audit(tx, actor, "base_salary.updated", change.periodId, {
      before: describe(memberId, covering!),
      after: describe(memberId, { ...covering!, ...next, amount: next.monthlyAmount }),
    });
    return;
  }
  if (change.closePeriodId) {
    await tx.baseSalaryPeriod.update({
      where: { id: change.closePeriodId },
      data: { validTo: day },
    });
  }
  await create(tx, actor, {
    memberId,
    validFrom: day,
    validTo: change.validTo ? parseDay(change.validTo) : null,
    ...next,
  });
}

/** Takes a mistyped or cancelled change back out; the salary before it runs on in its place. */
export async function removeBaseSalary(
  periodId: string,
  actor: ActorContext,
  deps: { tx?: Tx } = {},
) {
  const work = async (tx: Tx) => {
    const target = await tx.baseSalaryPeriod.findUnique({
      where: { id: periodId },
      select: { memberId: true },
    });
    if (!target) throw new SalaryError("not_found");

    await lockMember(tx, target.memberId);
    const periods = await readPeriods(tx, target.memberId);
    const removed = periods.find((period) => period.id === periodId);
    // Someone else removed it while this one waited for the lock.
    if (!removed) throw new SalaryError("not_found");

    await tx.baseSalaryPeriod.delete({ where: { id: removed.id } });
    const predecessor = findPredecessor(periods, removed);
    if (predecessor) {
      await tx.baseSalaryPeriod.update({
        where: { id: predecessor.id },
        data: { validTo: removed.validTo ? parseDay(removed.validTo) : null },
      });
    }
    await audit(tx, actor, "base_salary.deleted", removed.id, {
      before: describe(target.memberId, removed),
    });
  };
  await (deps.tx ? work(deps.tx) : prisma.$transaction(work));
}

/**
 * Somebody who becomes a contractor has no salary from that day, and a planned one falls away. Should
 * they be hired again, the salary then is a first one: there is no contract left to amend.
 */
export async function endBaseSalaryForProfileChange(
  tx: Tx,
  input: { memberId: string; from: string },
  actor: ActorContext,
) {
  const { memberId, from } = input;
  await lockMember(tx, memberId);

  for (const period of await readPeriods(tx, memberId)) {
    if (period.validTo !== null && period.validTo <= from) continue;
    const before = describe(memberId, period);
    if (period.validFrom >= from) {
      await tx.baseSalaryPeriod.delete({ where: { id: period.id } });
      await audit(tx, actor, "base_salary.deleted", period.id, { before });
      continue;
    }
    await tx.baseSalaryPeriod.update({
      where: { id: period.id },
      data: { validTo: parseDay(from) },
    });
    await audit(tx, actor, "base_salary.updated", period.id, {
      before,
      after: describe(memberId, { ...period, validTo: from }),
    });
  }
}

async function create(tx: Tx, actor: ActorContext, data: PeriodData) {
  const created = await tx.baseSalaryPeriod.create({
    data: { ...data, createdByMemberId: actor.actorMemberId },
    select: { id: true },
  });
  await audit(tx, actor, "base_salary.created", created.id, {
    after: describe(data.memberId, mapSalaryPeriod({ id: created.id, ...data })),
  });
}

type PeriodData = {
  memberId: string;
  validFrom: Date;
  validTo: Date | null;
  monthlyAmount: string;
  currencyCode: string;
  note: string | null;
};

async function readPeriods(tx: Tx, memberId: string) {
  const periods = await tx.baseSalaryPeriod.findMany({ where: { memberId }, ...periodSelect });
  return periods.map(mapSalaryPeriod);
}

/** Two admins changing the same history at once would otherwise both split the same period. */
async function lockMember(tx: Tx, memberId: string) {
  await tx.$queryRaw`SELECT id FROM members WHERE id = ${memberId}::uuid FOR NO KEY UPDATE`;
}

function describe(memberId: string, period: Omit<SalaryPeriod, "id">) {
  const { validFrom, validTo, amount, currencyCode } = period;
  return { memberId, validFrom, validTo, amount, currencyCode };
}

async function audit(
  tx: Tx,
  actor: ActorContext,
  action: "base_salary.created" | "base_salary.updated" | "base_salary.deleted",
  targetId: string,
  change: { before?: Prisma.InputJsonValue; after?: Prisma.InputJsonValue },
) {
  await tx.auditLog.create({
    data: {
      actorMemberId: actor.actorMemberId,
      action,
      targetType: "base_salary_period",
      targetId,
      ...change,
      ...actor.requestMetadata,
    },
  });
}

function parseAmount(value: string) {
  if (!isAmountInput(value)) throw new SalaryError("invalid_amount");
  return Number(value).toFixed(2);
}

function parseCurrency(value: string) {
  const code = normalizeCurrencyCode(value);
  if (!isSupportedCurrencyCode(code)) throw new SalaryError("invalid_currency");
  return code;
}

function parseDay(value: string) {
  if (!isDateValue(value)) throw new SalaryError("invalid_date");
  return new Date(`${value}T00:00:00.000Z`);
}

function toIsoDay(date: Date) {
  return date.toISOString().slice(0, 10);
}
