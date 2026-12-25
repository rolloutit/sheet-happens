import { shiftDateValue } from "@/src/lib/leave-days";
import { schedulePeriodOn } from "@/src/lib/work-schedules";
import { listSchedulePeriods } from "@/src/server/attendance/schedules";
import {
  basePayOf,
  daysOf,
  isEmployeeOn,
  normOf,
  profileOn,
  salaryOn,
  splitSalary,
  splitTimesheet,
  type Employment,
} from "@/src/server/cost-split";
import { prisma } from "@/src/server/db/client";
import { invoiceNumberKey } from "@/src/server/invoices/invoice-number";
import { getHolidayCoverage } from "@/src/server/leave/holidays";
import { listSalaryPeriods } from "@/src/server/salaries";
import { parseDateOnly } from "@/src/server/time-tracking/dates";

import { fetchQuickExpenses, isQuickConfigured, type QuickDeps } from "./client";
import {
  bookedCents,
  buildLines,
  DAYS_AFTER_MONTH,
  findInvoice,
  findPayslip,
  fromCents,
  type Booked,
  type CalculatedPart,
  type QuickComparison,
  type QuickPreviewLine,
} from "./compare";
import { employmentOf, employmentSelect, hoursOf } from "./employee-hours";
import { confirmedItems, confirmedKey } from "./decisions";
import { QuickError, type QuickErrorCode } from "./errors";
import { costTypeIdOf, restCostTypeIdOf } from "./rest-targets";

export type QuickPreviewPerson = {
  key: string;
  memberId: string;
  memberName: string;
  kind: "EMPLOYEE" | "CONTRACTOR";
  /** What is divided. Null when neither a payslip nor a base salary is known. */
  amount: string | null;
  currencyCode: string;
  amountSource: "payslip" | "base_salary" | "timesheet";
  minutes: number;
  /** The contracted time of the month. Null for a contractor. */
  normMinutes: number | null;
  invoiceNumber: string | null;
  lines: QuickPreviewLine[];
  comparison: QuickComparison;
};

export type QuickPreview = {
  month: string;
  people: QuickPreviewPerson[];
  /** Contractors with hours in the month and no submitted timesheet to divide by. */
  withoutTimesheet: { memberId: string; memberName: string; minutes: number }[];
  /** Projects of the month that are on no cost type. */
  unpairedProjects: string[];
  /** Somebody's rest has nowhere to go, because no general salary cost type is set. */
  salaryCostTypeMissing: boolean;
  /** The holidays of the year are not known, so the norm is too high. */
  holidaysMissing: boolean;
  /** Why there is nothing to compare with. */
  quickError: QuickErrorCode | null;
};

/**
 * How a finished month is divided over QUiCK's cost types, next to what is booked there. Only reads,
 * here and in QUiCK.
 *
 * An employee's gross salary is what is booked for the payslip, bonuses and part months included. The
 * stored base salary stands in for it until the payslip is there. A contractor is divided by the lines
 * of the submitted timesheet, never by live entries.
 */
export async function getQuickPreview(month: string, deps: QuickDeps = {}): Promise<QuickPreview> {
  const days = daysOf(month);
  const [first, last] = [days[0]!, days.at(-1)!];
  const range = { gte: parseDateOnly(first), lte: parseDateOnly(last) };
  let quickError: QuickErrorCode | null = isQuickConfigured(deps.env) ? null : "not_configured";

  const [entries, timesheets, costTypeRows, settings, coverage, inQuick] = await Promise.all([
    prisma.timeEntry.groupBy({
      by: ["memberId", "projectId", "localDate"],
      where: { deletedAt: null, localDate: range },
      _sum: { durationMinutes: true },
    }),
    prisma.timesheet.findMany({
      where: {
        periodStart: range.gte,
        status: { not: "REJECTED" },
        currentRevisionId: { not: null },
      },
      select: {
        ...{ id: true, contractorMemberId: true, currentRevisionId: true, currencyCode: true },
        invoices: {
          where: { status: { in: ["UPLOADED", "ACCEPTED"] }, role: { not: "CANCELLATION" } },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { invoiceNumber: true },
        },
      },
    }),
    prisma.quickCostType.findMany(),
    prisma.quickSettings.findUnique({ where: { id: "system" } }),
    getHolidayCoverage(first, last),
    quickError
      ? null
      : fetchQuickExpenses({ from: first, to: shiftDateValue(last, DAYS_AFTER_MONTH) }, deps).catch(
          (error: unknown) => {
            if (!(error instanceof QuickError)) throw error;
            quickError = error.code;
            return null;
          },
        ),
  ]);
  const contractorIds = timesheets.map(({ contractorMemberId }) => contractorMemberId);

  const [snapshot, members, otherInvoices] = await Promise.all([
    prisma.timesheetSnapshotLine.groupBy({
      by: ["timesheetRevisionId", "projectId"],
      where: { timesheetRevisionId: { in: timesheets.map((sheet) => sheet.currentRevisionId!) } },
      _sum: { durationMinutes: true, lineAmount: true },
    }),
    prisma.member.findMany({
      where: {
        OR: [
          { id: { in: [...entries.map(({ memberId }) => memberId), ...contractorIds] } },
          { currentProfile: "EMPLOYEE" },
          { profilePeriods: { some: { profile: "EMPLOYEE", validFrom: { lte: range.lte } } } },
        ],
      },
      select: {
        ...{ id: true, displayName: true, ...employmentSelect },
        quickMemberPairing: { select: { partnerId: true, restCostTypeId: true } },
      },
    }),
    prisma.contractorInvoice.findMany({
      where: {
        timesheet: { contractorMemberId: { in: contractorIds } },
        timesheetId: { notIn: timesheets.map(({ id }) => id) },
        ...{ status: { in: ["UPLOADED", "ACCEPTED"] }, role: { not: "CANCELLATION" } },
      },
      select: { invoiceNumber: true, timesheet: { select: { contractorMemberId: true } } },
    }),
  ]);
  const memberIds = members.map(({ id }) => id);
  const confirmed = await confirmedItems(contractorIds);
  const projectIds = [...entries, ...snapshot].map(({ projectId }) => projectId);
  const [salaries, schedules, projects] = await Promise.all([
    listSalaryPeriods(prisma, memberIds),
    listSchedulePeriods(memberIds),
    prisma.project.findMany({
      where: { id: { in: [...new Set(projectIds)] } },
      select: {
        id: true,
        name: true,
        isInternal: true,
        quickPairing: { select: { costTypeId: true } },
      },
    }),
  ]);

  // --- From here on it is arithmetic.
  const costTypes = costTypeRows.map(({ id, name, quickId, missingSince }) => ({
    ...{ id, name, quickId, missing: missingSince !== null },
  }));
  const typeById = new Map(costTypes.map((type) => [type.id, type]));
  const typeOf = (id: string | null | undefined) => (id ? (typeById.get(id) ?? null) : null);
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const unpairedProjects = new Set<string>();
  const projectPart = (line: { projectId: string; minutes: number; cents: number | null }) => {
    const project = projectById.get(line.projectId)!;
    const costType = typeOf(costTypeIdOf(project, settings));
    if (!costType) unpairedProjects.add(project.name);
    return {
      costType,
      project: { projectId: project.id, projectName: project.name, minutes: line.minutes },
      cents: line.cents,
    } satisfies CalculatedPart;
  };
  const linesOf = (parts: CalculatedPart[], booked: Booked | null) =>
    buildLines({
      ...{ parts, booked, costTypes },
      costTypeNames: inQuick?.costTypeNames ?? new Map<number, string>(),
    });

  const holidays = new Set(coverage.holidays.map(({ date }) => date));
  const people: QuickPreviewPerson[] = [];
  const withoutTimesheet: QuickPreview["withoutTimesheet"] = [];
  let salaryCostTypeMissing = false;

  for (const row of members) {
    const pairing = row.quickMemberPairing;
    const partnerId = pairing?.partnerId ?? null;
    const base = { memberId: row.id, memberName: row.displayName };
    const member = employmentOf(row, {
      ...{ salary: salaries.get(row.id), schedules: schedules.get(row.id) },
    });
    const own = hoursOf(
      member,
      entries.filter(({ memberId }) => memberId === row.id),
    );

    // --- As an employee.
    const employedDays = days.filter((day) => profileOn(member, day) === "EMPLOYEE");
    const worked = own.filter(({ profile }) => profile === "EMPLOYEE");
    const isPaidOrScheduled = days.some(
      (day) =>
        isEmployeeOn(member, day) &&
        (salaryOn(member, day) !== null || schedulePeriodOn(member.schedules, day) !== null),
    );
    const payslip =
      inQuick && partnerId !== null && employedDays.length > 0
        ? findPayslip(inQuick.expenses, partnerId, month)
        : null;
    if (worked.length > 0 || isPaidOrScheduled || payslip) {
      const known = payslip
        ? { cents: bookedCents(payslip), currencyCode: payslip.currencyCode ?? "HUF" }
        : baseSalaryOf(member, month);
      const norm = normOf(member, month, { holidays });
      const split = splitSalary({
        ...{ grossCents: known?.cents ?? 0, currencyCode: known?.currencyCode ?? "HUF" },
        ...{ worked, normMinutes: norm },
      });
      const cents = (amount: number) => (known ? amount : null);
      const parts: CalculatedPart[] = split.lines.map((line) =>
        projectPart({ ...line, cents: cents(line.cents) }),
      );
      const minutes = split.lines.reduce((sum, line) => sum + line.minutes, 0);
      if (split.restCents !== 0 || (!known && minutes < norm) || parts.length === 0) {
        const costType = typeOf(restCostTypeIdOf(pairing, settings));
        if (!costType) salaryCostTypeMissing = true;
        parts.push({ costType, project: null, cents: cents(split.restCents) });
      }
      const { lines, agrees, isComplete } = linesOf(parts, payslip);
      people.push({
        ...{ ...base, key: `${row.id}:employee`, kind: "EMPLOYEE", lines, minutes },
        ...{ amount: known && fromCents(known.cents), currencyCode: known?.currencyCode ?? "HUF" },
        ...{ amountSource: payslip ? "payslip" : "base_salary", normMinutes: norm },
        invoiceNumber: null,
        comparison: !inQuick
          ? "not_checked"
          : partnerId === null
            ? "no_partner"
            : !payslip
              ? "not_found"
              : verdict(isComplete, agrees),
      });
    }

    // --- As a contractor.
    const sheet = timesheets.find(({ contractorMemberId }) => contractorMemberId === row.id);
    if (!sheet) {
      const minutes = own
        .filter(({ profile }) => profile === "CONTRACTOR")
        .reduce((sum, entry) => sum + entry.minutes, 0);
      if (minutes > 0) withoutTimesheet.push({ ...base, minutes });
      continue;
    }
    const { currencyCode } = sheet;
    const split = splitTimesheet({
      currencyCode,
      lines: snapshot
        .filter(({ timesheetRevisionId }) => timesheetRevisionId === sheet.currentRevisionId)
        .map(({ projectId, _sum }) => ({
          ...{ projectId, minutes: _sum.durationMinutes ?? 0 },
          cents: Math.round(Number(_sum.lineAmount ?? 0) * 100),
        })),
    });
    const invoiceNumber = sheet.invoices[0]?.invoiceNumber ?? null;
    const invoice =
      inQuick && partnerId !== null && invoiceNumber !== null
        ? findInvoice(
            inQuick.expenses,
            partnerId,
            invoiceNumber,
            confirmed.get(confirmedKey(row.id, invoiceNumber)),
          )
        : null;
    const isShared =
      invoiceNumber !== null &&
      otherInvoices.some(
        (other) =>
          other.timesheet.contractorMemberId === row.id &&
          invoiceNumberKey(other.invoiceNumber) === invoiceNumberKey(invoiceNumber),
      );
    const { lines, agrees, isComplete } = linesOf(split.lines.map(projectPart), invoice);
    people.push({
      ...{ ...base, key: `${row.id}:contractor`, kind: "CONTRACTOR", lines, currencyCode },
      ...{ amount: fromCents(split.totalCents), amountSource: "timesheet", normMinutes: null },
      ...{ minutes: split.lines.reduce((sum, line) => sum + line.minutes, 0), invoiceNumber },
      comparison: !inQuick
        ? "not_checked"
        : partnerId === null
          ? "no_partner"
          : invoiceNumber === null
            ? "no_invoice"
            : !invoice
              ? "not_found"
              : invoice.currencyCode !== currencyCode
                ? "other_currency"
                : isShared
                  ? "shared_invoice"
                  : verdict(isComplete, agrees),
    });
  }

  const byName = (left: { memberName: string }, right: { memberName: string }) =>
    left.memberName.localeCompare(right.memberName, "hu");
  return {
    ...{ month, salaryCostTypeMissing, quickError },
    people: people.sort(byName),
    withoutTimesheet: withoutTimesheet.sort(byName),
    unpairedProjects: [...unpairedProjects].sort((left, right) => left.localeCompare(right, "hu")),
    holidaysMissing: coverage.missingYears.length > 0,
  };
}

const verdict = (isComplete: boolean, agrees: boolean) =>
  !isComplete ? "incomplete" : agrees ? "matches" : "differs";

/** The same pay as in the margin report. Two currencies in one month cannot be added up. */
function baseSalaryOf(member: Employment, month: string) {
  const [pay, ...others] = basePayOf(member, month);
  if (!pay || others.length > 0) return null;
  return { cents: pay.grossCents, currencyCode: pay.currencyCode };
}
