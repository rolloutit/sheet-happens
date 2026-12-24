import { DEFAULT_PROJECT_COLOR_TOKEN, isProjectColorToken } from "@/src/lib/project-colors";
import type { ProjectColorToken } from "@/src/lib/project-colors";
import { getDefaultPayslipMonth } from "@/src/lib/payslip-month-options";
import { idSearchParam } from "@/src/lib/search-params";
import {
  isEmployedOn,
  schedulePeriodOn,
  type WorkSchedulePresetValue,
} from "@/src/lib/work-schedules";
import { getSchedulePeriods, type SchedulePeriodRow } from "@/src/server/attendance/schedules";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import {
  listAmendmentStatusForAdmin,
  listOrderStatusForAdmin,
  type AmendmentStatusRow,
} from "@/src/server/contracts";
import { prisma } from "@/src/server/db/client";
import {
  ALLOWANCE_FIRST_YEAR,
  getAllowanceSummaries,
  listLeaveForAdmin,
  type AllowanceSummary,
} from "@/src/server/leave";
import { getLastClosedWeekMissing } from "@/src/server/notifications/week-status";
import { listPayslipsForAdmin } from "@/src/server/payslips";
import {
  listAssignmentRatesForAdmin,
  listMemberRatesForAdmin,
  type AdminRatePeriodRow,
} from "@/src/server/rates";
import { findableProject } from "@/src/server/search/providers/directory";
import { getMemberMonthOverview, type MemberMonthOverview } from "@/src/server/time-tracking";
import {
  addDays,
  formatDateOnly,
  getMonthEnd,
  getMonthStart,
  parseDateOnly,
} from "@/src/server/time-tracking/dates";
import { listTimesheetsForAdmin, type AdminTimesheetRow } from "@/src/server/timesheets";

import { getPersonForAdmin, type AdminPersonRow } from "./people";

/**
 * Everything the admin pages know about one member, read through the queries of those pages.
 *
 * Read-only: nothing here writes, an audit entry included, so a payslip is a month here and never a
 * link to its PDF. A timesheet shows the hours and the amount its revision stored. Client rates are
 * left out: they are not what the member is paid. An employee's base salary stays on the rates page,
 * and only a contract amendment it still needs is named here; `pay` is the internal hourly rate
 * (docs/person-page.md).
 */

const PAPERWORK_SHOWN = 6;
const PAST_LEAVE_SHOWN = 5;
const LEAVE_LOADED = 100;

export type PersonProject = {
  assignmentId: string;
  projectId: string;
  name: string;
  colorToken: ProjectColorToken;
  isInternal: boolean;
  projectArchived: boolean;
  state: "current" | "upcoming" | "ended";
  validFrom: string;
  /** The last day, inclusive. */
  validTo: string | null;
};

export type PersonMonth = {
  /** The first of the month, `YYYY-MM-DD`. */
  month: string;
  /** What the report of the month counts; declared hours are no part of it. */
  trackedMinutes: number;
  declaredMinutes: number;
  /** The projects with hours, most hours first. */
  projects: { projectId: string; name: string; minutes: number }[];
};

export type PersonRate = Pick<
  AdminRatePeriodRow,
  "hourlyRate" | "currencyCode" | "validFrom" | "validTo"
>;
export type PersonPay = { current: PersonRate | null; next: PersonRate | null };

export type PersonTimesheet = Pick<
  AdminTimesheetRow,
  "id" | "periodStart" | "status" | "totalMinutes" | "totalAmount" | "currencyCode"
> & { invoice: { number: string; status: InvoiceStatus } | null };

type InvoiceStatus = "UPLOADED" | "ACCEPTED" | "REJECTED" | "REPLACED" | "CANCELLED" | "DELETED";

export type PersonLeave = {
  id: string;
  kind: "vacation" | "sick";
  dayPart: "FULL" | "MORNING" | "AFTERNOON";
  startDate: string;
  endDate: string;
  workdays: number;
  note: string | null;
  /** An ended sick leave without its sick note. */
  noteMissing: boolean;
};

/** Something an admin has to do, or to ask for. Each comes from the rule of an existing page. */
export type PersonAttention =
  | { kind: "timesheet"; timesheetId: string; month: string; step: "approve" | "invoice" | "pay" }
  | { kind: "timesheet-missing"; month: string }
  | { kind: "payslip-missing"; month: string }
  | { kind: "week-missing"; weekStart: string; weekEnd: string; projectNames: string[] }
  | { kind: "sick-note-missing"; count: number }
  | { kind: "leave-pending"; count: number }
  | { kind: "allowance-unset"; year: number }
  | { kind: "schedule-review" }
  | { kind: "rate-missing" }
  | { kind: "orders"; count: number }
  | { kind: "amendment"; effectiveFrom: string; problem: AmendmentProblem };

/** What is wrong with the contract amendment of a base salary. */
export type AmendmentProblem = "missing" | "draft" | "unsigned" | "differs";

export type PersonOverview = {
  person: AdminPersonRow;
  /** The work schedule of today, for an employee who has one. */
  schedule: { preset: WorkSchedulePresetValue; validFrom: string } | null;
  attention: PersonAttention[];
  projects: PersonProject[];
  /** This month, then the one before; for an archived member the last month with hours instead. */
  months: PersonMonth[];
  pay: PersonPay & { projects: (PersonPay & { assignmentId: string; name: string })[] };
  /** `null` for somebody who neither gets payslips nor has any from before. The same below. */
  payslips: { months: { id: string; month: string }[]; total: number } | null;
  timesheets: { rows: PersonTimesheet[]; total: number } | null;
  /** Employees only, like the leave page. */
  leave: {
    allowance: AllowanceSummary | null;
    upcoming: PersonLeave[];
    past: PersonLeave[];
  } | null;
};

/**
 * `null` when there is nobody to show: a malformed or unknown id, and an anonymized member. An
 * archived one is shown as they left: nothing of theirs is current, and nothing is asked of them.
 */
export async function getPersonOverviewForAdmin(
  memberId: string,
  { today }: { today: string },
): Promise<PersonOverview | null> {
  await requireAdminAppMemberForAction();
  const id = idSearchParam(memberId);
  const person = id ? await getPersonForAdmin(id, { includeArchived: true }) : null;
  if (!id || !person || person.anonymized) return null;

  const isEmployee = person.profileValue === "EMPLOYEE";
  const isArchived = person.state === "locked";
  const thisMonth = getMonthStart(parseDateOnly(today));
  const newestMonth = isArchived ? await getLastMonthWithHours(id, thisMonth) : thisMonth;

  const [
    assigned,
    months,
    payRows,
    projectPay,
    payslips,
    timesheets,
    leave,
    periods,
    orders,
    amendments,
    week,
  ] = await Promise.all([
    listPersonProjects(id, today),
    Promise.all(
      [newestMonth, getMonthStart(addDays(newestMonth, -1))].map((monthStart) =>
        getMemberMonthOverview({ memberId: id, monthStart }),
      ),
    ),
    listMemberRatesForAdmin({ memberId: id }),
    listAssignmentRatesForAdmin({ memberId: id }),
    listPayslipsForAdmin({ employeeMemberId: id, pageSize: PAPERWORK_SHOWN }),
    loadTimesheets(id),
    isEmployee ? loadLeave(id, today) : null,
    isEmployee && !isArchived ? getSchedulePeriods(id) : [],
    isEmployee || isArchived ? [] : listOrderStatusForAdmin(today, { memberId: id }),
    isEmployee && !isArchived ? listAmendmentStatusForAdmin(today, { memberId: id }) : [],
    isArchived ? null : getLastClosedWeekMissing(),
  ]);

  const running = new Set(
    assigned.filter(({ state }) => state !== "ended").map(({ assignmentId }) => assignmentId),
  );
  // Archiving leaves the assignments as they were, but nobody works on them any more.
  const projects = isArchived
    ? assigned.map((project) => ({ ...project, state: "ended" as const }))
    : assigned;
  const pay: PersonOverview["pay"] = {
    ...toPay(payRows[0]?.ratePeriods ?? [], today),
    // A rate of a project's own is a contractor's thing; what an employee kept from before is over.
    projects: isEmployee
      ? []
      : projectPay
          .filter(({ assignmentId }) => running.has(assignmentId))
          .map((row) => ({
            assignmentId: row.assignmentId,
            name: row.projectName,
            ...toPay(row.overrideRatePeriods, today),
          }))
          .filter(({ current, next }) => current ?? next)
          .sort((a, b) => a.name.localeCompare(b.name)),
  };
  const personMonths = months.map(toPersonMonth);
  const payslipMonths = payslips.rows.map((row) => ({
    id: row.id,
    month: formatDateOnly(row.periodStart),
  }));
  const schedule = schedulePeriodOn(periods, today);

  return {
    person,
    schedule: schedule && { preset: schedule.preset, validFrom: schedule.validFrom },
    attention: listAttention({
      person,
      today,
      projects,
      lastMonth: personMonths[1]!,
      pay,
      payslipMonths: payslipMonths.map(({ month }) => month),
      timesheets: [...timesheets.waiting, ...timesheets.rows],
      // The leave page does not list an archived member, so nothing could be done there.
      leave: isArchived ? null : leave,
      periods,
      ordersOpen: orders.filter(
        (order) =>
          !order.ended &&
          (order.state !== "signed" || order.amountDiffers || order.previousDiffers),
      ).length,
      amendments,
      weekMissing: week && {
        weekStart: week.weekStart,
        weekEnd: week.weekEnd,
        projectNames: week.rows.find((row) => row.memberId === id)?.projectNames ?? [],
      },
    }),
    projects,
    months: personMonths,
    pay,
    payslips:
      isEmployee || payslips.totalItems > 0
        ? { months: payslipMonths, total: payslips.totalItems }
        : null,
    timesheets:
      !isEmployee || timesheets.total > 0
        ? { rows: timesheets.rows, total: timesheets.total }
        : null,
    leave: leave && {
      // Without one set there is no balance to show of somebody who has left.
      allowance: isArchived && !leave.allowance?.allowanceHalfDays ? null : leave.allowance,
      upcoming: leave.upcoming,
      past: leave.past,
    },
  };
}

/** What waits for an admin, the most urgent first: money, then missing records, then settings. */
export function listAttention(input: {
  person: Pick<AdminPersonRow, "state" | "profileValue">;
  today: string;
  projects: readonly Pick<PersonProject, "assignmentId" | "state">[];
  lastMonth: Pick<PersonMonth, "month" | "trackedMinutes" | "declaredMinutes">;
  pay: Pick<PersonOverview["pay"], "current"> & {
    projects: readonly { assignmentId: string; current: PersonRate | null }[];
  };
  payslipMonths: readonly string[];
  timesheets: readonly Pick<PersonTimesheet, "id" | "periodStart" | "status">[];
  leave: { allowance: AllowanceSummary | null; pendingCount: number; missingNotes: number } | null;
  periods: readonly SchedulePeriodRow[];
  ordersOpen: number;
  amendments: readonly AmendmentStatusRow[];
  weekMissing: { weekStart: string; weekEnd: string; projectNames: string[] } | null;
}): PersonAttention[] {
  const { leave, lastMonth, periods, today, weekMissing } = input;
  const isActive = input.person.state === "active";
  const isEmployee = input.person.profileValue === "EMPLOYEE";
  const items: PersonAttention[] = [];

  // Open business stays open whoever has left since; the rest is asked of active people only.
  const seen = new Set<string>();
  for (const { id, periodStart, status } of input.timesheets) {
    const step = WAITING_STEPS[status];
    if (!step || seen.has(id)) continue;
    seen.add(id);
    items.push({ kind: "timesheet", timesheetId: id, month: periodStart, step });
  }

  if (
    isActive &&
    !isEmployee &&
    lastMonth.trackedMinutes + lastMonth.declaredMinutes > 0 &&
    !input.timesheets.some(({ periodStart }) => periodStart === lastMonth.month)
  ) {
    items.push({ kind: "timesheet-missing", month: lastMonth.month });
  }

  // The payslips page looks for the month before; one who was not employed in it has none to get.
  const payslipMonth = `${getDefaultPayslipMonth(parseDateOnly(today))}-01`;
  if (
    isActive &&
    isEmployee &&
    !input.payslipMonths.includes(payslipMonth) &&
    (periods.length === 0 || isEmployedInMonth(periods, payslipMonth))
  ) {
    items.push({ kind: "payslip-missing", month: payslipMonth });
  }

  if (weekMissing && weekMissing.projectNames.length > 0) {
    items.push({ kind: "week-missing", ...weekMissing });
  }
  if (leave && leave.missingNotes > 0) {
    items.push({ kind: "sick-note-missing", count: leave.missingNotes });
  }
  if (leave && leave.pendingCount > 0) {
    items.push({ kind: "leave-pending", count: leave.pendingCount });
  }
  if (!isActive) return items;

  if (periods.some(({ needsReview }) => needsReview)) items.push({ kind: "schedule-review" });
  if (
    leave?.allowance &&
    leave.allowance.year >= ALLOWANCE_FIRST_YEAR &&
    leave.allowance.allowanceHalfDays === null &&
    isEmployedOn(periods, today)
  ) {
    items.push({ kind: "allowance-unset", year: leave.allowance.year });
  }
  if (!input.pay.current && !paidOnEveryProject(input.projects, input.pay.projects)) {
    items.push({ kind: "rate-missing" });
  }
  if (input.ordersOpen > 0) items.push({ kind: "orders", count: input.ordersOpen });
  for (const row of input.amendments) {
    const problem = amendmentProblem(row);
    if (problem && row.effectiveFrom) {
      items.push({ kind: "amendment", effectiveFrom: row.effectiveFrom, problem });
    }
  }

  return items;
}

/** What the admin does next with a timesheet; the other statuses wait for the contractor. */
const WAITING_STEPS: Partial<Record<AdminTimesheetRow["status"], "approve" | "invoice" | "pay">> = {
  SUBMITTED: "approve",
  INVOICED: "invoice",
  ACCEPTED: "pay",
};

/** The states of the list on the rates page. A first salary, or none on record, needs no amendment. */
function amendmentProblem(row: AmendmentStatusRow): AmendmentProblem | null {
  if (row.ended || row.state === "original" || row.state === "unknown") return null;
  // Before "unsigned": a paper with the wrong amount should not be signed.
  if (row.amountDiffers || row.previousDiffers) return "differs";
  return row.state === "signed" ? null : row.state;
}

function isEmployedInMonth(periods: readonly SchedulePeriodRow[], month: string) {
  const end = formatDateOnly(getMonthEnd(parseDateOnly(month)));
  return periods.some(
    ({ validFrom, validTo }) => validFrom <= end && (validTo === null || validTo >= month),
  );
}

function paidOnEveryProject(
  projects: readonly Pick<PersonProject, "assignmentId" | "state">[],
  rates: readonly { assignmentId: string; current: PersonRate | null }[],
) {
  const current = projects.filter(({ state }) => state === "current");
  const paid = new Set(rates.filter((rate) => rate.current).map((rate) => rate.assignmentId));
  return current.length > 0 && current.every(({ assignmentId }) => paid.has(assignmentId));
}

/** The rate of today and the first one planned after it. A rate's `validTo` is exclusive. */
function toPay(periods: readonly AdminRatePeriodRow[], today: string): PersonPay {
  const pick = (period: AdminRatePeriodRow | undefined): PersonRate | null =>
    period
      ? {
          hourlyRate: period.hourlyRate,
          currencyCode: period.currencyCode,
          validFrom: period.validFrom,
          validTo: period.validTo,
        }
      : null;
  const planned = periods
    .filter(({ validFrom }) => validFrom > today)
    .sort((a, b) => a.validFrom.localeCompare(b.validFrom));

  return {
    current: pick(
      periods.find(
        ({ validFrom, validTo }) => validFrom <= today && (validTo === null || validTo > today),
      ),
    ),
    next: pick(planned[0]),
  };
}

function toPersonMonth(overview: MemberMonthOverview): PersonMonth {
  return {
    month: overview.monthStart,
    trackedMinutes: overview.trackedMinutes,
    declaredMinutes: overview.declaredMinutes,
    projects: [...overview.tracked, ...overview.declared]
      .map(({ projectId, name, minutes }) => ({ projectId, name, minutes: minutes ?? 0 }))
      .filter(({ minutes }) => minutes > 0)
      .sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name)),
  };
}

const STATE_ORDER: Record<PersonProject["state"], number> = { current: 0, upcoming: 1, ended: 2 };

async function listPersonProjects(memberId: string, today: string): Promise<PersonProject[]> {
  const assignments = await prisma.projectAssignment.findMany({
    where: { memberId, project: findableProject },
    select: {
      id: true,
      active: true,
      validFrom: true,
      validTo: true,
      project: {
        select: { id: true, name: true, colorToken: true, status: true, isInternal: true },
      },
    },
  });

  return assignments
    .map(({ id, active, project, ...dates }): PersonProject => {
      const validFrom = formatDateOnly(dates.validFrom);
      const validTo = dates.validTo ? formatDateOnly(dates.validTo) : null;
      const projectArchived = project.status === "ARCHIVED";
      const ended = !active || projectArchived || (validTo !== null && validTo < today);

      return {
        assignmentId: id,
        projectId: project.id,
        name: project.name,
        colorToken: isProjectColorToken(project.colorToken)
          ? project.colorToken
          : DEFAULT_PROJECT_COLOR_TOKEN,
        isInternal: project.isInternal,
        projectArchived,
        state: ended ? "ended" : validFrom > today ? "upcoming" : "current",
        validFrom,
        validTo,
      };
    })
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name));
}

/** The month of the last logged or declared hours, or this month for somebody without any. */
async function getLastMonthWithHours(memberId: string, thisMonth: Date) {
  const [entry, declaration] = await Promise.all([
    prisma.timeEntry.findFirst({
      where: { memberId, deletedAt: null },
      orderBy: { localDate: "desc" },
      select: { localDate: true },
    }),
    prisma.monthlyHourDeclaration.findFirst({
      where: { memberId },
      orderBy: { periodStart: "desc" },
      select: { periodStart: true },
    }),
  ]);
  const months = [entry?.localDate, declaration?.periodStart].flatMap((date) =>
    date ? [getMonthStart(date).getTime()] : [],
  );
  return months.length > 0 ? new Date(Math.max(...months)) : thisMonth;
}

async function loadTimesheets(memberId: string) {
  const list = (filters: { status?: string[]; pageSize?: string }) =>
    listTimesheetsForAdmin({ contractor: memberId, includePaid: "1", ...filters });
  const [recent, waiting] = await Promise.all([
    list({ pageSize: String(PAPERWORK_SHOWN) }),
    list({ status: Object.keys(WAITING_STEPS), pageSize: "100" }),
  ]);
  const invoices = await prisma.contractorInvoice.findMany({
    where: { timesheetId: { in: recent.rows.map(({ id }) => id) }, status: { not: "DELETED" } },
    orderBy: { createdAt: "desc" },
    select: { timesheetId: true, invoiceNumber: true, status: true },
  });

  return {
    total: recent.totalItems,
    waiting: waiting.rows,
    rows: recent.rows.map((row): PersonTimesheet => {
      const invoice = invoices.find(({ timesheetId }) => timesheetId === row.id);
      return {
        id: row.id,
        periodStart: row.periodStart,
        status: row.status,
        totalMinutes: row.totalMinutes,
        totalAmount: row.totalAmount,
        currencyCode: row.currencyCode,
        invoice: invoice ? { number: invoice.invoiceNumber, status: invoice.status } : null,
      };
    }),
  };
}

async function loadLeave(memberId: string, today: string) {
  const year = Number(today.slice(0, 4));
  const [{ rows, pendingCount }, summaries] = await Promise.all([
    listLeaveForAdmin(
      { month: null, memberIds: [memberId], types: [], hr: "all", page: 1 },
      { pageSize: LEAVE_LOADED, includeArchived: true },
    ),
    getAllowanceSummaries({ memberIds: [memberId], year, today }),
  ]);
  // Newest first, as the leave page lists them.
  const leaves = rows.map((row): PersonLeave => ({
    id: row.id,
    kind: row.kind === "sick" ? "sick" : "vacation",
    dayPart: row.dayPart,
    startDate: row.startDate,
    endDate: row.endDate,
    workdays: row.workdays,
    note: row.note,
    noteMissing: row.kind === "sick" && row.endDate < today && !row.attachment,
  }));
  // The dashboard asks for the notes of this month and the last one; older months are closed.
  const notesFrom = formatDateOnly(getMonthStart(addDays(getMonthStart(parseDateOnly(today)), -1)));

  return {
    pendingCount,
    allowance: summaries[0] ?? null,
    missingNotes: leaves.filter(({ endDate, noteMissing }) => noteMissing && endDate >= notesFrom)
      .length,
    upcoming: leaves.filter(({ endDate }) => endDate >= today).reverse(),
    past: leaves.filter(({ endDate }) => endDate < today).slice(0, PAST_LEAVE_SHOWN),
  };
}
