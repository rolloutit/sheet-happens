import { createHash } from "node:crypto";

import { shiftDateValue } from "@/src/lib/leave-days";
import { lastFinishedMonth } from "@/src/lib/quick-routes";
import { isAmountInput } from "@/src/lib/rate-amount";
import { listSchedulePeriods } from "@/src/server/attendance/schedules";
import { daysOf, normOf, splitSalary } from "@/src/server/cost-split";
import { prisma } from "@/src/server/db/client";
import type { QuickSendStatus } from "@/src/server/db/generated/enums";
import { getHolidayCoverage } from "@/src/server/leave/holidays";
import { readPayslipGross } from "@/src/server/payslips/gross-salary";
import { getObjectStorage } from "@/src/server/storage";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";

import { fetchQuickExpenses, isQuickConfigured, type QuickDeps } from "./client";
import { DAYS_AFTER_MONTH, findPayslip, fromCents } from "./compare";
import {
  auditQuick,
  removeUnusedPendingTypes,
  SETTINGS_ID,
  writeQuick,
  type QuickActor,
} from "./cost-types";
import { employmentOf, employmentSelect, hoursOf } from "./employee-hours";
import { QuickError, type QuickErrorCode } from "./errors";
import { nameKey } from "./names";
import { costTypesOf, planCostTypes } from "./project-types";
import { restCostTypeIdOf } from "./rest-targets";
import { requestQuickSend } from "./sends";

/**
 * An admin confirms the gross salary of a payslip and the split of it, and that is what is booked in
 * QUiCK. Pay data: only behind an admin check, and never in the audit log.
 */

const CURRENCY = "HUF";

export type QuickPayslip = {
  payslipId: string;
  memberId: string;
  memberName: string;
  /** The approved one, or else what stands in the PDF. Null when that could not be read. */
  gross: { amount: string; isApproved: boolean } | null;
  approvedAt: string | null;
  approvedByName: string | null;
  inQuick: "found" | "not_found" | "no_partner" | "not_checked";
  /** Where the approved split stands in the queue. */
  send: { status: QuickSendStatus; lastError: QuickErrorCode | null } | null;
  /** The file was replaced after the payslip had been sent, so it has to be approved again. */
  isReplaced: boolean;
  /** Whether the split can be looked at and approved now. */
  canApprove: boolean;
};

export type QuickPayslips = {
  month: string;
  payslips: QuickPayslip[];
  quickError: QuickErrorCode | null;
};

export type QuickPayslipSplit = {
  payslipId: string;
  memberName: string;
  month: string;
  grossAmount: string;
  currencyCode: string;
  minutes: number;
  /** The contracted time of the month. */
  normMinutes: number;
  shares: {
    costType: string;
    /** Still to be created in QUiCK. */
    isNew: boolean;
    projects: { projectId: string; projectName: string; minutes: number }[];
    isRest: boolean;
    amount: string;
  }[];
  /** The holidays of the year are not known, so the norm is too high. */
  holidaysMissing: boolean;
  /** Says which split was looked at. Another one is not approved with it. */
  fingerprint: string;
};

/** The payslips of a finished month, with what is known of them in QUiCK. Only reads. */
export async function getQuickPayslips(
  month: string,
  deps: QuickDeps = {},
): Promise<QuickPayslips> {
  const days = daysOf(month);
  const [first, last] = [days[0]!, days.at(-1)!];
  let quickError: QuickErrorCode | null = isQuickConfigured(deps.env) ? null : "not_configured";

  const rows = await prisma.payslip.findMany({
    where: {
      periodStart: parseDateOnly(first),
      document: { status: "AVAILABLE", deletedAt: null },
    },
    select: {
      id: true,
      document: { select: { storageBucket: true, storageKey: true } },
      employee: {
        select: {
          ...{ id: true, displayName: true, firstName: true, lastName: true },
          quickMemberPairing: { select: { partnerId: true } },
          quickSends: {
            where: { kind: "PAYSLIP", documentKey: month },
            select: { status: true, lastError: true, sentAt: true },
          },
        },
      },
      quickApproval: {
        select: {
          ...{ grossAmount: true, approvedAt: true },
          approvedBy: { select: { displayName: true } },
        },
      },
    },
  });

  const range = { from: first, to: shiftDateValue(last, DAYS_AFTER_MONTH) };
  const [inQuick, readCents] = await Promise.all([
    quickError || rows.length === 0
      ? null
      : fetchQuickExpenses(range, deps).catch((error: unknown) => {
          if (!(error instanceof QuickError)) throw error;
          quickError = error.code;
          return null;
        }),
    Promise.all(
      rows.map(({ document, employee, quickApproval }) =>
        quickApproval ? null : readGross(document, { employee, month }, deps),
      ),
    ),
  ]);
  const isConfigured = isQuickConfigured(deps.env);

  const payslips = rows.map(({ id, employee, quickApproval }, index): QuickPayslip => {
    const partnerId = employee.quickMemberPairing?.partnerId ?? null;
    const [row] = employee.quickSends;
    // Without an approval the queue has nothing to send, whatever its row says.
    const send = quickApproval ? (row ?? null) : null;
    const isWaiting = send?.status === "PENDING" && !send.lastError;
    const cents = readCents[index] ?? null;
    return {
      ...{ payslipId: id, memberId: employee.id, memberName: employee.displayName },
      gross: quickApproval
        ? { amount: quickApproval.grossAmount.toFixed(2), isApproved: true }
        : cents === null
          ? null
          : { amount: fromCents(cents), isApproved: false },
      approvedAt: quickApproval?.approvedAt.toISOString() ?? null,
      approvedByName: quickApproval?.approvedBy?.displayName ?? null,
      inQuick: !inQuick
        ? "not_checked"
        : partnerId === null
          ? "no_partner"
          : findPayslip(inQuick.expenses, partnerId, month)
            ? "found"
            : "not_found",
      // Only `sends.ts` writes it, and only codes.
      send: send && { status: send.status, lastError: send.lastError as QuickErrorCode | null },
      isReplaced: !quickApproval && row?.sentAt != null,
      canApprove: isConfigured && partnerId !== null && !isWaiting,
    };
  });
  return {
    ...{ month, quickError },
    payslips: payslips.sort((left, right) => left.memberName.localeCompare(right.memberName, "hu")),
  };
}

/** Null when the file cannot be fetched either: then the admin types the amount in. */
async function readGross(
  document: { storageBucket: string; storageKey: string },
  {
    employee: owner,
    month,
  }: { employee: { displayName: string; firstName: string; lastName: string }; month: string },
  deps: QuickDeps,
) {
  try {
    const { body } = await (deps.storage ?? getObjectStorage)().getObject({
      ...{ bucket: document.storageBucket, key: document.storageKey },
    });
    return await readPayslipGross(new Uint8Array(body), { owner, month });
  } catch {
    return null;
  }
}

type PayslipInput = {
  payslipId: string;
  /** Like `1234567.00`. */
  grossAmount: string;
  /** In the admin's timezone: only a month that is over can be divided. */
  today: string;
};

/** The split of a payslip by the hours, for an admin to look at. Changes no pairing. */
export async function getPayslipSplit(
  input: PayslipInput,
  actor: QuickActor,
  deps: QuickDeps = {},
): Promise<QuickPayslipSplit> {
  return (await workOutSplit(input, actor, deps)).split;
}

/**
 * Approves the split that was looked at, and puts the payslip in the queue. A project that is new to
 * QUiCK is paired with a cost type of its own name, which is created there with the cost.
 */
export async function approvePayslip(
  { fingerprint, ...input }: PayslipInput & { fingerprint: string },
  actor: QuickActor,
  deps: QuickDeps & { now?: Date } = {},
) {
  const seen = await workOutSplit(input, actor, deps);
  if (seen.split.fingerprint !== fingerprint) throw new QuickError("split_changed");
  await costTypesOf(seen.projectIds, deps, actor);
  const { split, costTypeIds, documentId, memberId } = await workOutSplit(input, actor, deps);
  if (split.fingerprint !== fingerprint) throw new QuickError("split_changed");

  const { payslipId, month } = split;
  const now = deps.now ?? new Date();
  await writeQuick(async (tx) => {
    // Locked, so that the file is not replaced between this check and the approval.
    await tx.$queryRaw`SELECT id FROM payslips WHERE id = ${payslipId}::uuid FOR UPDATE`;
    const payslip = await tx.payslip.findUnique({
      where: { id: payslipId },
      select: { documentId: true },
    });
    if (payslip?.documentId !== documentId) throw new QuickError("split_changed");

    const approval = {
      ...{ grossAmount: split.grossAmount, currencyCode: CURRENCY },
      ...{ approvedAt: now, approvedByMemberId: actor.actorMemberId },
    };
    await tx.quickPayslipApproval.upsert({
      ...{ where: { payslipId }, create: { payslipId, ...approval }, update: approval },
    });
    await tx.quickPayslipShare.deleteMany({ where: { payslipId } });
    await tx.quickPayslipShare.createMany({
      data: split.shares.map(({ amount }, index) => {
        const costTypeId = costTypeIds[index];
        if (!costTypeId) throw new QuickError("unknown_cost_type");
        return { payslipId, costTypeId, amount };
      }),
    });
    await removeUnusedPendingTypes(tx);
    await requestQuickSend({ kind: "PAYSLIP", memberId, documentKey: month }, tx, now);
    await auditQuick(tx, actor, {
      ...{ action: "quick_payslip.approved", targetType: "payslip", targetId: payslipId },
      // No amount and no split: they are pay data.
      after: { memberId, month },
    });
  });
}

/** Everything that keeps the payslip from being sent is found out here, before it is approved. */
async function workOutSplit(input: PayslipInput, actor: QuickActor, deps: QuickDeps) {
  if (!isQuickConfigured(deps.env)) throw new QuickError("not_configured");
  if (!isAmountInput(input.grossAmount)) throw new QuickError("invalid_amount");
  const grossCents = Math.round(Number(input.grossAmount) * 100);

  const payslip = await prisma.payslip.findFirst({
    where: { id: input.payslipId, document: { status: "AVAILABLE", deletedAt: null } },
    select: {
      ...{ id: true, documentId: true, periodStart: true },
      employee: {
        select: {
          ...{ id: true, displayName: true, ...employmentSelect },
          quickMemberPairing: { select: { partnerId: true, restCostTypeId: true } },
        },
      },
    },
  });
  const month = payslip && formatDateOnly(payslip.periodStart).slice(0, 7);
  if (!payslip || !month || month > lastFinishedMonth(input.today)) {
    throw new QuickError("not_found");
  }
  const { employee, documentId } = payslip;
  const pairing = employee.quickMemberPairing;
  if (pairing?.partnerId == null) throw new QuickError("partner_unpaired");

  const days = daysOf(month);
  const [first, last] = [days[0]!, days.at(-1)!];
  const [entries, schedules, coverage, settings] = await Promise.all([
    prisma.timeEntry.groupBy({
      by: ["projectId", "localDate"],
      where: {
        ...{ memberId: employee.id, deletedAt: null },
        localDate: { gte: parseDateOnly(first), lte: parseDateOnly(last) },
      },
      _sum: { durationMinutes: true },
    }),
    listSchedulePeriods([employee.id]),
    getHolidayCoverage(first, last),
    prisma.quickSettings.findUnique({ where: { id: SETTINGS_ID } }),
  ]);
  const member = employmentOf(employee, { schedules: schedules.get(employee.id) });
  const norm = normOf(member, month, {
    holidays: new Set(coverage.holidays.map(({ date }) => date)),
  });
  const { lines, restCents } = splitSalary({
    ...{ grossCents, currencyCode: CURRENCY, normMinutes: norm },
    worked: hoursOf(member, entries).filter(({ profile }) => profile === "EMPLOYEE"),
  });
  const paid = lines.filter(({ cents }) => cents !== 0);
  const projectIds = paid.map(({ projectId }) => projectId);

  const planned = await planCostTypes(projectIds, deps, actor);
  const restTypeId = restCents === 0 ? null : restCostTypeIdOf(pairing, settings);
  if (restCents !== 0 && restTypeId === null) throw new QuickError("rest_unpaired");
  const [types, projects] = await Promise.all([
    prisma.quickCostType.findMany({
      where: {
        id: {
          in: [...planned.values()].flatMap((own) => own.costTypeId ?? []).concat(restTypeId ?? []),
        },
      },
    }),
    prisma.project.findMany({
      where: { id: { in: projectIds } },
      select: { id: true, name: true },
    }),
  ]);
  if (types.some(({ missingSince }) => missingSince !== null)) {
    throw new QuickError("cost_type_gone");
  }

  type Share = QuickPayslipSplit["shares"][number] & { costTypeId: string | null; cents: number };
  const shares = new Map<string, Share>();
  const shareOf = (costTypeId: string | null, newName: string) => {
    const type = types.find(({ id }) => id === costTypeId);
    const costType = type?.name ?? newName;
    const quickId = type?.quickId ?? null;
    // One that is still to be created goes by name, so that it keeps its place once it is written down.
    // QUiCK may have two whose names differ only by an accent.
    const key = quickId === null ? `new:${nameKey(costType)}` : `quick:${quickId}`;
    const known = shares.get(key);
    if (known) return known;
    const share: Share = {
      ...{ costTypeId, costType, isNew: quickId === null },
      ...{ projects: [], isRest: false, amount: "", cents: 0 },
    };
    shares.set(key, share);
    return share;
  };
  for (const { projectId, minutes, cents } of paid) {
    const { costTypeId, name } = planned.get(projectId)!;
    const share = shareOf(costTypeId, name);
    const projectName = projects.find(({ id }) => id === projectId)!.name;
    share.projects.push({ projectId, projectName, minutes });
    share.cents += cents;
  }
  if (restCents !== 0) {
    const share = shareOf(restTypeId, "");
    share.isRest = true;
    share.cents += restCents;
  }
  const ordered = [...shares].sort(
    ([leftKey, left], [rightKey, right]) =>
      right.cents - left.cents ||
      nameKey(left.costType).localeCompare(nameKey(right.costType)) ||
      leftKey.localeCompare(rightKey),
  );

  const grossAmount = fromCents(grossCents);
  const content = [documentId, grossAmount, ...ordered.map(([key, { cents }]) => [key, cents])];
  const split: QuickPayslipSplit = {
    ...{ payslipId: payslip.id, memberName: employee.displayName, month, grossAmount },
    ...{ currencyCode: CURRENCY, normMinutes: norm },
    minutes: lines.reduce((sum, line) => sum + line.minutes, 0),
    shares: ordered.map(([, { costType, isNew, projects: onIt, isRest, cents }]) => ({
      ...{ costType, isNew, projects: onIt, isRest, amount: fromCents(cents) },
    })),
    holidaysMissing: coverage.missingYears.length > 0,
    fingerprint: createHash("sha256").update(JSON.stringify(content)).digest("hex"),
  };
  return {
    ...{ split, projectIds, documentId, memberId: employee.id },
    costTypeIds: ordered.map(([, { costTypeId }]) => costTypeId),
  };
}
