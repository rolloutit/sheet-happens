import type { SchedulePeriod } from "@/src/lib/work-schedules";
import { listSchedulePeriods } from "@/src/server/attendance/schedules";
import type { Prisma } from "@/src/server/db/generated/client";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";
import { lockMemberRow } from "@/src/server/time-tracking/leave-guard";

import {
  ALLOWANCE_MAX_HALF_DAYS,
  halfDaysInYear,
  loadLatestStatements,
  statementCutoff,
  type AllowanceStatement,
} from "./allowance";

/**
 * Aligns a member's leave balance to the official figures of a payslip ("Fizetett szabadság").
 *
 * The statement is a baseline: for its year, allowance = the statement's total and used = the
 * statement's used + vacation recorded in the app after the statement's month. Leave recorded on or
 * before that month no longer counts; the payslip already includes it, recorded or not. The latest
 * month wins, and an older payslip is stored but changes nothing.
 */

/** The prefix of the allowance note this module writes; the UI and the next reconcile recognise it. */
export const PAYSLIP_ALLOWANCE_NOTE_PREFIX = "Bérjegyzék alapján";

export type PayslipReconcileSkipReason =
  | "unreadable"
  | "leave_block_missing"
  | "invalid_number"
  | "inconsistent_numbers"
  | "period_missing"
  | "name_missing"
  | "name_mismatch"
  | "month_mismatch"
  | "older_than_applied"
  | "not_employee"
  | "no_payslip"
  | "failed";

export type BalanceNumbers = {
  /** `null` when no allowance was set. */
  allowanceHalfDays: number | null;
  usedHalfDays: number;
  /** `null` when no allowance was set. */
  availableHalfDays: number | null;
};

export type PayslipReconcileOutcome =
  | {
      status: "matched";
      year: number;
      /** `YYYY-MM`. */
      asOfMonth: string;
      numbers: BalanceNumbers;
    }
  | {
      status: "updated";
      year: number;
      asOfMonth: string;
      before: BalanceNumbers;
      after: BalanceNumbers;
      /** What happened to the allowance row. */
      allowance: "set" | "changed" | "unchanged";
    }
  | {
      status: "skipped";
      reason: PayslipReconcileSkipReason;
      year?: number;
      asOfMonth?: string;
    };

export type PayslipStatementInput = {
  memberId: string;
  payslipId: string;
  year: number;
  /** `YYYY-MM-01`. */
  asOfMonth: string;
  totalHalfDays: number;
  usedHalfDays: number;
  availableHalfDays: number;
};

type RecordedLeave = {
  startDate: string;
  endDate: string;
  dayPart: "FULL" | "MORNING" | "AFTERNOON";
};

function numbersFor(input: {
  allowanceHalfDays: number | null;
  statement: AllowanceStatement | null;
  leaves: readonly RecordedLeave[];
  year: number;
  schedule: readonly SchedulePeriod[];
  holidayDates: readonly string[];
}): BalanceNumbers {
  const notBefore = input.statement ? statementCutoff(input.statement.asOfMonth) : undefined;
  const recorded = input.leaves.reduce(
    (sum, leave) =>
      sum + halfDaysInYear(leave, input.year, input.schedule, input.holidayDates, notBefore),
    0,
  );
  const usedHalfDays = (input.statement?.usedHalfDays ?? 0) + recorded;
  return {
    allowanceHalfDays: input.allowanceHalfDays,
    usedHalfDays,
    availableHalfDays:
      input.allowanceHalfDays === null ? null : input.allowanceHalfDays - usedHalfDays,
  };
}

function monthLabel(asOfMonth: string) {
  return asOfMonth.slice(0, 7);
}

const HU_MONTHS = [
  "január",
  "február",
  "március",
  "április",
  "május",
  "június",
  "július",
  "augusztus",
  "szeptember",
  "október",
  "november",
  "december",
];

/** "Bérjegyzék alapján (2026. november)": written into the allowance note. */
export function payslipAllowanceNote(asOfMonth: string) {
  const [year, month] = asOfMonth.split("-").map(Number) as [number, number];
  return `${PAYSLIP_ALLOWANCE_NOTE_PREFIX} (${year}. ${HU_MONTHS[month - 1]})`;
}

/**
 * Stores the statement and aligns the allowance to it, inside the caller's transaction. Taking the
 * member lock and reading everything after it keeps two uploads from interleaving. `holidays` are
 * the year's, loaded before the transaction (that may reach the network).
 */
export async function applyLeaveBalanceStatement(
  tx: Prisma.TransactionClient,
  input: PayslipStatementInput & {
    holidays: { dates: string[] };
    actorMemberId: string;
    now: Date;
    requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
  },
): Promise<PayslipReconcileOutcome> {
  const asOf = monthLabel(input.asOfMonth);
  await lockMemberRow(tx, input.memberId);

  const member = await tx.member.findFirst({
    where: { id: input.memberId, deletedAt: null, status: { not: "DELETED" } },
    select: { currentProfile: true },
  });
  if (member?.currentProfile !== "EMPLOYEE") {
    return { status: "skipped", reason: "not_employee", year: input.year, asOfMonth: asOf };
  }
  if (input.totalHalfDays > ALLOWANCE_MAX_HALF_DAYS) {
    return { status: "skipped", reason: "invalid_number", year: input.year, asOfMonth: asOf };
  }

  const statementData = {
    memberId: input.memberId,
    year: input.year,
    asOfMonth: parseDateOnly(input.asOfMonth),
    totalHalfDays: input.totalHalfDays,
    usedHalfDays: input.usedHalfDays,
    availableHalfDays: input.availableHalfDays,
  };
  const current = (await loadLatestStatements(tx, [input.memberId], input.year)).get(
    input.memberId,
  );

  // An older payslip is kept, so deleting a newer one brings it back, but never applied.
  if (current && current.payslipId !== input.payslipId && current.asOfMonth > input.asOfMonth) {
    await tx.leaveBalanceStatement.upsert({
      where: { payslipId: input.payslipId },
      create: {
        ...statementData,
        payslipId: input.payslipId,
        createdByMemberId: input.actorMemberId,
        createdAt: input.now,
      },
      update: statementData,
    });
    return {
      status: "skipped",
      reason: "older_than_applied",
      year: input.year,
      asOfMonth: asOf,
    };
  }

  const [allowanceRow, leaves, schedules] = await Promise.all([
    tx.leaveAllowance.findUnique({
      where: { memberId_year: { memberId: input.memberId, year: input.year } },
      select: { halfDays: true, note: true },
    }),
    tx.leave.findMany({
      where: {
        memberId: input.memberId,
        deletedAt: null,
        type: "VACATION",
        startDate: { lte: parseDateOnly(`${input.year}-12-31`) },
        endDate: { gte: parseDateOnly(`${input.year}-01-01`) },
      },
      select: { startDate: true, endDate: true, dayPart: true },
    }),
    listSchedulePeriods([input.memberId]),
  ]);
  const schedule = schedules.get(input.memberId) ?? [];
  const recorded = leaves.map((leave) => ({
    startDate: formatDateOnly(leave.startDate),
    endDate: formatDateOnly(leave.endDate),
    dayPart: leave.dayPart,
  }));
  const common = {
    leaves: recorded,
    year: input.year,
    schedule,
    holidayDates: input.holidays.dates,
  };

  // What the app shows today (under the statement already applied, if any) against what it will.
  const before = numbersFor({
    ...common,
    allowanceHalfDays: allowanceRow?.halfDays ?? current?.totalHalfDays ?? null,
    statement: current ?? null,
  });
  const incoming: AllowanceStatement = {
    payslipId: input.payslipId,
    asOfMonth: input.asOfMonth,
    totalHalfDays: input.totalHalfDays,
    usedHalfDays: input.usedHalfDays,
    availableHalfDays: input.availableHalfDays,
  };
  const after = numbersFor({
    ...common,
    allowanceHalfDays: input.totalHalfDays,
    statement: incoming,
  });

  const ownBefore = await tx.leaveBalanceStatement.findUnique({
    where: { payslipId: input.payslipId },
    select: { totalHalfDays: true, usedHalfDays: true, availableHalfDays: true, asOfMonth: true },
  });
  const statementChanged =
    !ownBefore ||
    ownBefore.totalHalfDays !== input.totalHalfDays ||
    ownBefore.usedHalfDays !== input.usedHalfDays ||
    ownBefore.availableHalfDays !== input.availableHalfDays ||
    formatDateOnly(ownBefore.asOfMonth) !== input.asOfMonth;
  if (statementChanged) {
    await tx.leaveBalanceStatement.upsert({
      where: { payslipId: input.payslipId },
      create: {
        ...statementData,
        payslipId: input.payslipId,
        createdByMemberId: input.actorMemberId,
        createdAt: input.now,
      },
      update: statementData,
    });
  }

  const allowanceChanged = allowanceRow?.halfDays !== input.totalHalfDays;
  const noteIsOurs = allowanceRow?.note?.startsWith(PAYSLIP_ALLOWANCE_NOTE_PREFIX) ?? false;
  const noteStale = noteIsOurs && allowanceRow?.note !== payslipAllowanceNote(input.asOfMonth);
  if (allowanceChanged || noteStale) {
    const note = payslipAllowanceNote(input.asOfMonth);
    await tx.leaveAllowance.upsert({
      where: { memberId_year: { memberId: input.memberId, year: input.year } },
      create: {
        memberId: input.memberId,
        year: input.year,
        halfDays: input.totalHalfDays,
        note,
        createdByMemberId: input.actorMemberId,
        updatedByMemberId: input.actorMemberId,
        createdAt: input.now,
        updatedAt: input.now,
      },
      update: {
        halfDays: input.totalHalfDays,
        note,
        updatedByMemberId: input.actorMemberId,
        updatedAt: input.now,
      },
    });
  }

  const numbersEqual =
    before.allowanceHalfDays === after.allowanceHalfDays &&
    before.usedHalfDays === after.usedHalfDays;

  if (statementChanged || allowanceChanged || noteStale) {
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "leave_balance.reconciled",
        targetType: "member",
        targetId: input.memberId,
        before: { year: input.year, ...before },
        after: {
          year: input.year,
          ...after,
          asOfMonth: asOf,
          payslipId: input.payslipId,
          statementHalfDays: {
            total: input.totalHalfDays,
            used: input.usedHalfDays,
            available: input.availableHalfDays,
          },
        },
        ...input.requestMetadata,
        createdAt: input.now,
      },
    });
  }

  if (numbersEqual) {
    return { status: "matched", year: input.year, asOfMonth: asOf, numbers: after };
  }
  return {
    status: "updated",
    year: input.year,
    asOfMonth: asOf,
    before,
    after,
    allowance: allowanceRow ? (allowanceChanged ? "changed" : "unchanged") : "set",
  };
}

/**
 * After a payslip's statement is gone, the year's previous statement applies again: set the
 * allowance back to its total, or, with none left, drop the note this module wrote. Only when the
 * removed statement was the applied (latest) one: removing an older, never-applied statement leaves
 * the allowance, a hand edit included, alone. Runs inside the delete's or replace's transaction.
 */
export async function restoreAfterStatementRemoved(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    year: number;
    /** `YYYY-MM-01` of the statement that was removed. */
    removedAsOfMonth: string;
    actorMemberId: string;
    now: Date;
    requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
  },
) {
  await lockMemberRow(tx, input.memberId);
  const previous = (await loadLatestStatements(tx, [input.memberId], input.year)).get(
    input.memberId,
  );
  // A newer statement is still there, so the removed one was never the applied one.
  if (previous && previous.asOfMonth > input.removedAsOfMonth) return;
  const row = await tx.leaveAllowance.findUnique({
    where: { memberId_year: { memberId: input.memberId, year: input.year } },
    select: { halfDays: true, note: true },
  });
  if (!row) return;

  if (previous) {
    const note = payslipAllowanceNote(previous.asOfMonth);
    if (row.halfDays === previous.totalHalfDays && row.note === note) return;
    await tx.leaveAllowance.update({
      where: { memberId_year: { memberId: input.memberId, year: input.year } },
      data: {
        halfDays: previous.totalHalfDays,
        note,
        updatedByMemberId: input.actorMemberId,
        updatedAt: input.now,
      },
    });
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "leave_balance.reconciled",
        targetType: "member",
        targetId: input.memberId,
        before: { year: input.year, allowanceHalfDays: row.halfDays },
        after: {
          year: input.year,
          allowanceHalfDays: previous.totalHalfDays,
          asOfMonth: monthLabel(previous.asOfMonth),
          payslipId: previous.payslipId,
          reason: "payslip_removed",
        },
        ...input.requestMetadata,
        createdAt: input.now,
      },
    });
    return;
  }

  // No statement left: the number stays (nobody knows a better one) but it is no longer "from a payslip".
  if (row.note?.startsWith(PAYSLIP_ALLOWANCE_NOTE_PREFIX)) {
    await tx.leaveAllowance.update({
      where: { memberId_year: { memberId: input.memberId, year: input.year } },
      data: { note: null, updatedByMemberId: input.actorMemberId, updatedAt: input.now },
    });
  }
}
