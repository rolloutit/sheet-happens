import { prisma } from "@/src/server/db/client";
import { loadYearHolidays } from "@/src/server/leave/allowance";
import {
  applyLeaveBalanceStatement,
  type PayslipReconcileOutcome,
} from "@/src/server/leave/payslip-balance";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage";
import { formatDateOnly } from "@/src/server/time-tracking/dates";

import { namesOverlap } from "./batch-pages";
import { parsePayslipLeave, payslipNameMatchesMember } from "./leave-statement";
import { extractPdfTextItems } from "./pdf-text";

type RequestMetadata = { ipAddress?: string | null; userAgent?: string | null };

export type MemberReconcileResult = {
  memberId: string;
  memberName: string;
  outcome: PayslipReconcileOutcome;
};

/**
 * Reads one payslip's PDF and aligns the member's leave balance to it. Never throws for a document
 * problem: a PDF that cannot be read, or that is not this member's or this month's, is reported as
 * a skip so the upload itself stands.
 */
export async function reconcileLeaveFromPayslip(
  input: {
    payslipId: string;
    /** The uploaded bytes; otherwise the stored document is read. */
    bytes?: Uint8Array;
    /** An admin looked at whose payslip this is, so a name that fits only in part is enough. */
    personConfirmed?: boolean;
    actorMemberId: string;
    requestMetadata?: RequestMetadata;
  },
  deps: { storage?: ObjectStorage; now?: Date } = {},
): Promise<PayslipReconcileOutcome> {
  try {
    const payslip = await prisma.payslip.findUnique({
      where: { id: input.payslipId },
      select: {
        id: true,
        periodStart: true,
        employee: {
          select: { id: true, displayName: true, firstName: true, lastName: true },
        },
        document: { select: { storageBucket: true, storageKey: true } },
      },
    });
    if (!payslip) return { status: "skipped", reason: "no_payslip" };

    const period = formatDateOnly(payslip.periodStart);
    const [periodYear, periodMonth] = period.split("-").map(Number) as [number, number];

    let bytes = input.bytes;
    if (!bytes) {
      const stored = await (deps.storage ?? getObjectStorage()).getObject({
        bucket: payslip.document.storageBucket,
        key: payslip.document.storageKey,
      });
      bytes = new Uint8Array(stored.body);
    }

    let items;
    try {
      items = await extractPdfTextItems(bytes);
    } catch {
      return { status: "skipped", reason: "unreadable", year: periodYear };
    }
    const parsed = parsePayslipLeave(items);
    if (!parsed.ok) return { status: "skipped", reason: parsed.reason, year: periodYear };
    const { figures } = parsed;

    const isSamePerson =
      payslipNameMatchesMember(figures.name, payslip.employee) ||
      (input.personConfirmed && namesOverlap(figures.name, payslip.employee));
    if (!isSamePerson) {
      return { status: "skipped", reason: "name_mismatch", year: periodYear };
    }
    if (figures.year !== periodYear || figures.month !== periodMonth) {
      return { status: "skipped", reason: "month_mismatch", year: periodYear };
    }

    // Holidays may need the network, so they are read before the transaction opens.
    const holidays = (await loadYearHolidays([figures.year])).get(figures.year) ?? { dates: [] };
    const now = deps.now ?? new Date();
    return await prisma.$transaction((tx) =>
      applyLeaveBalanceStatement(tx, {
        memberId: payslip.employee.id,
        payslipId: payslip.id,
        year: figures.year,
        asOfMonth: period,
        totalHalfDays: figures.totalHalfDays,
        usedHalfDays: figures.usedHalfDays,
        availableHalfDays: figures.availableHalfDays,
        holidays,
        actorMemberId: input.actorMemberId,
        now,
        requestMetadata: input.requestMetadata,
      }),
    );
  } catch (error) {
    console.error("[payslips] leave reconciliation failed", error);
    return { status: "skipped", reason: "failed" };
  }
}

/**
 * Every employee's latest uploaded payslip, reconciled one after the other. Idempotent: a second
 * run finds every statement already applied and reports "matched" without writing an audit entry.
 */
export async function reconcileLeaveFromLatestPayslips(
  input: { actorMemberId: string; requestMetadata?: RequestMetadata },
  deps: { storage?: ObjectStorage; now?: Date } = {},
): Promise<MemberReconcileResult[]> {
  const members = await prisma.member.findMany({
    where: { currentProfile: "EMPLOYEE", deletedAt: null, status: { not: "DELETED" } },
    orderBy: [{ displayName: "asc" }],
    select: {
      id: true,
      displayName: true,
      payslips: {
        orderBy: { periodStart: "desc" },
        take: 1,
        select: { id: true },
      },
    },
  });

  const results: MemberReconcileResult[] = [];
  for (const member of members) {
    const latest = member.payslips[0];
    const outcome: PayslipReconcileOutcome = latest
      ? await reconcileLeaveFromPayslip({ ...input, payslipId: latest.id }, deps)
      : { status: "skipped", reason: "no_payslip" };
    results.push({ memberId: member.id, memberName: member.displayName, outcome });
  }
  return results;
}
