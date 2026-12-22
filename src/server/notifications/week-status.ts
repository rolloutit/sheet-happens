import { eachDateValue, isWeekendDateValue } from "@/src/lib/leave-days";
import { scheduleSlotOn } from "@/src/lib/work-schedules";
import { listSchedulePeriods } from "@/src/server/attendance/schedules";
import { prisma } from "@/src/server/db/client";
import { getPublicHolidaysInRange } from "@/src/server/leave/holidays";
import { addDays, formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";
import {
  getClosedThrough,
  getTimeLockStartsAt,
  isExemptFromTimeLock,
} from "@/src/server/time-tracking/time-lock";
import { resolveTrackingMode } from "@/src/server/time-tracking/tracking-mode";

/**
 * One week of tracked time per member, as the weekly-lock notifications read it: the Friday and
 * Monday reminders, the Tuesday summary, the Tuesday admin digest and the dashboard list all start
 * here, so they can never disagree about who was missing what.
 *
 * Only **tracked** assignments count. A declared project has no weekly deadline, so it is neither
 * reminded about nor reported missing. A member whose every workday that week is a public holiday
 * or a full-day leave is `leaveCovered`: they get no reminder, no summary and no digest line.
 * Workdays follow the work schedule for an employee who has one (a 32-hour week has no Friday);
 * everyone else works Monday to Friday.
 */

export type MemberWeekProject = {
  projectId: string;
  projectName: string;
  minutes: number;
  /** The member marked the project as not worked on that week. */
  inactive: boolean;
};

export type MemberWeekStatus = {
  memberId: string;
  email: string;
  locale: string;
  memberName: string;
  /** An admin, whom the weekly lock does not bind; the notifications word the deadline for that. */
  lockExempt: boolean;
  leaveCovered: boolean;
  projects: MemberWeekProject[];
};

export async function loadTrackedWeekStatus(input: {
  weekStart: Date;
  weekEnd: Date;
  now?: Date;
}): Promise<MemberWeekStatus[]> {
  const assignments = await prisma.projectAssignment.findMany({
    where: {
      active: true,
      validFrom: { lte: input.weekEnd },
      OR: [{ validTo: null }, { validTo: { gte: input.weekStart } }],
      member: { status: "ACTIVE", deletedAt: null },
      project: { status: "ACTIVE", deletedAt: null },
    },
    select: {
      memberId: true,
      projectId: true,
      trackingMode: true,
      member: {
        select: {
          id: true,
          email: true,
          locale: true,
          role: true,
          displayName: true,
          defaultTrackingMode: true,
        },
      },
      project: { select: { name: true } },
    },
  });
  const tracked = assignments.filter(
    (assignment) => resolveTrackingMode(assignment.member, assignment).mode === "TRACKED",
  );
  if (tracked.length === 0) return [];

  const memberIds = unique(tracked.map(({ memberId }) => memberId));
  const projectIds = unique(tracked.map(({ projectId }) => projectId));
  const weekStartIso = formatDateOnly(input.weekStart);
  const weekEndIso = formatDateOnly(input.weekEnd);

  const [entries, inactiveWeeks, leaves, holidays, schedules] = await Promise.all([
    prisma.timeEntry.groupBy({
      by: ["memberId", "projectId"],
      where: {
        memberId: { in: memberIds },
        projectId: { in: projectIds },
        localDate: { gte: input.weekStart, lte: input.weekEnd },
        deletedAt: null,
      },
      _sum: { durationMinutes: true },
    }),
    prisma.inactiveProjectWeek.findMany({
      where: {
        memberId: { in: memberIds },
        projectId: { in: projectIds },
        weekStartDate: input.weekStart,
      },
      select: { memberId: true, projectId: true },
    }),
    prisma.leave.findMany({
      where: {
        memberId: { in: memberIds },
        deletedAt: null,
        dayPart: "FULL",
        startDate: { lte: input.weekEnd },
        endDate: { gte: input.weekStart },
      },
      select: { memberId: true, startDate: true, endDate: true },
    }),
    getPublicHolidaysInRange(weekStartIso, weekEndIso, { now: input.now }),
    listSchedulePeriods(memberIds),
  ]);

  const minutesByPair = new Map(
    entries.map((row) => [`${row.memberId}:${row.projectId}`, row._sum.durationMinutes ?? 0]),
  );
  const inactivePairs = new Set(
    inactiveWeeks.map(({ memberId, projectId }) => `${memberId}:${projectId}`),
  );
  const holidayDates = new Set(holidays.map((holiday) => holiday.date));
  const weekDays = eachDateValue(weekStartIso, weekEndIso).filter((day) => !holidayDates.has(day));
  const workdaysOf = (memberId: string) => {
    const periods = schedules.get(memberId) ?? [];
    return periods.length === 0
      ? weekDays.filter((day) => !isWeekendDateValue(day))
      : weekDays.filter((day) => scheduleSlotOn(periods, day) !== null);
  };
  const leaveDatesByMember = new Map<string, Set<string>>();
  for (const leave of leaves) {
    const dates = leaveDatesByMember.get(leave.memberId) ?? new Set<string>();
    for (const day of eachDateValue(
      formatDateOnly(leave.startDate),
      formatDateOnly(leave.endDate),
    )) {
      dates.add(day);
    }
    leaveDatesByMember.set(leave.memberId, dates);
  }

  const byMember = new Map<string, MemberWeekStatus>();
  for (const assignment of tracked) {
    const pairKey = `${assignment.memberId}:${assignment.projectId}`;
    let status = byMember.get(assignment.memberId);
    if (!status) {
      const leaveDates = leaveDatesByMember.get(assignment.memberId);
      status = {
        memberId: assignment.memberId,
        email: assignment.member.email,
        locale: assignment.member.locale,
        memberName: assignment.member.displayName,
        lockExempt: isExemptFromTimeLock(assignment.member.role),
        leaveCovered: workdaysOf(assignment.memberId).every((day) => leaveDates?.has(day) ?? false),
        projects: [],
      };
      byMember.set(assignment.memberId, status);
    }
    if (status.projects.some((project) => project.projectId === assignment.projectId)) continue;
    status.projects.push({
      projectId: assignment.projectId,
      projectName: assignment.project.name,
      minutes: minutesByPair.get(pairKey) ?? 0,
      inactive: inactivePairs.has(pairKey),
    });
  }

  return [...byMember.values()]
    .map((status) => ({
      ...status,
      projects: status.projects.sort((left, right) =>
        left.projectName.localeCompare(right.projectName),
      ),
    }))
    .sort((left, right) => left.memberName.localeCompare(right.memberName));
}

/** Projects with no entry and no "not worked on" marker that week. */
export function missingProjects(status: MemberWeekStatus) {
  return status.projects.filter((project) => project.minutes === 0 && !project.inactive);
}

export type ClosedWeekMissingRow = {
  memberId: string;
  memberName: string;
  email: string;
  projectNames: string[];
};

export type ClosedWeekMissing = {
  weekStart: string;
  weekEnd: string;
  rows: ClosedWeekMissingRow[];
};

/** Who left a project empty in a week, leave-covered members aside. */
export function buildMissingRows(statuses: MemberWeekStatus[]): ClosedWeekMissingRow[] {
  return statuses.flatMap((status) => {
    if (status.leaveCovered) return [];
    const missing = missingProjects(status);
    if (missing.length === 0) return [];
    return [
      {
        memberId: status.memberId,
        memberName: status.memberName,
        email: status.email,
        projectNames: missing.map((project) => project.projectName),
      },
    ];
  });
}

/**
 * The most recently closed week and who left it empty — the admin dashboard's list. `null` while
 * the lock is not live.
 */
export async function getLastClosedWeekMissing(
  input: { now?: Date } = {},
): Promise<ClosedWeekMissing | null> {
  const now = input.now ?? new Date();
  const closedThrough = getClosedThrough(now, getTimeLockStartsAt());
  if (!closedThrough) return null;

  const weekEnd = parseDateOnly(closedThrough);
  const weekStart = addDays(weekEnd, -6);
  const statuses = await loadTrackedWeekStatus({ weekStart, weekEnd, now });

  return {
    weekStart: formatDateOnly(weekStart),
    weekEnd: closedThrough,
    rows: buildMissingRows(statuses),
  };
}

function unique<T>(values: T[]) {
  return [...new Set(values)];
}
