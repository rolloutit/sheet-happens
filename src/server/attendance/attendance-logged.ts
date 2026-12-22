import {
  DEFAULT_PROJECT_COLOR_TOKEN,
  isProjectColorToken,
  type ProjectColorToken,
} from "@/src/lib/project-colors";
import { prisma } from "@/src/server/db/client";
import { parseDateOnly } from "@/src/server/time-tracking/dates";

import { monthDates } from "./attendance-month";

/**
 * What each employee logged in their timesheet in a month of the attendance record, beside what the
 * record says they were scheduled to work. It is a view for the admin and nothing more: it is kept
 * out of {@link AttendanceMonth} on purpose, so it never reaches the accountant's xlsx, the snapshot
 * hash or the change-since-last-look diff — a time entry edited on Tuesday must not read as a change
 * to the payroll record.
 *
 * Every live `TimeEntry` counts, declared ones included: a monthly declaration materializes exactly
 * one entry (`source = DECLARED`, dated the first of the month), so summing entries counts each
 * declared hour once and no declaration row needs to be read.
 */

export type AttendanceLoggedProject = {
  projectId: string;
  name: string;
  colorToken: ProjectColorToken;
  minutes: number;
};

export type AttendanceLoggedMember = {
  minutes: number;
  /** Largest first; ties by name. */
  projects: AttendanceLoggedProject[];
};

/** Logged time by member id. A member who logged nothing has no entry. */
export type AttendanceLoggedMonth = Record<string, AttendanceLoggedMember>;

export type AttendanceLoggedRow = { memberId: string; projectId: string; minutes: number };

export type AttendanceProjectInfo = { id: string; name: string; colorToken: string };

const collator = new Intl.Collator("hu", { sensitivity: "base" });

/** Groups per-member, per-project sums into the shape the table reads. Rows of 0 are dropped. */
export function buildAttendanceLogged(
  rows: readonly AttendanceLoggedRow[],
  projects: ReadonlyMap<string, AttendanceProjectInfo>,
): AttendanceLoggedMonth {
  const result: AttendanceLoggedMonth = {};

  for (const row of rows) {
    if (row.minutes <= 0) continue;
    const project = projects.get(row.projectId);
    const member = (result[row.memberId] ??= { minutes: 0, projects: [] });
    member.minutes += row.minutes;
    member.projects.push({
      projectId: row.projectId,
      name: project?.name ?? row.projectId,
      colorToken:
        project && isProjectColorToken(project.colorToken)
          ? project.colorToken
          : DEFAULT_PROJECT_COLOR_TOKEN,
      minutes: row.minutes,
    });
  }

  for (const member of Object.values(result)) {
    member.projects.sort(
      (left, right) => right.minutes - left.minutes || collator.compare(left.name, right.name),
    );
  }

  return result;
}

/**
 * The logged time of the given members in each of the given months of one year, keyed by month
 * (1–12). One aggregate per month; admin-only, authorization is the caller's.
 */
export async function loadAttendanceLogged(input: {
  year: number;
  months: readonly number[];
  memberIds: readonly string[];
}): Promise<Map<number, AttendanceLoggedMonth>> {
  const result = new Map<number, AttendanceLoggedMonth>();
  if (input.memberIds.length === 0) {
    for (const month of input.months) result.set(month, {});
    return result;
  }

  const grouped = await Promise.all(
    input.months.map(async (month) => {
      const dates = monthDates(input.year, month);
      const groups = await prisma.timeEntry.groupBy({
        by: ["memberId", "projectId"],
        where: {
          memberId: { in: [...input.memberIds] },
          deletedAt: null,
          localDate: {
            gte: parseDateOnly(dates[0]!),
            lte: parseDateOnly(dates[dates.length - 1]!),
          },
        },
        _sum: { durationMinutes: true },
      });
      return {
        month,
        rows: groups.map((group) => ({
          memberId: group.memberId,
          projectId: group.projectId,
          minutes: group._sum.durationMinutes ?? 0,
        })),
      };
    }),
  );

  const projectIds = [...new Set(grouped.flatMap(({ rows }) => rows.map((row) => row.projectId)))];
  const projects = projectIds.length
    ? await prisma.project.findMany({
        where: { id: { in: projectIds } },
        select: { id: true, name: true, colorToken: true },
      })
    : [];
  const projectById = new Map(projects.map((project) => [project.id, project]));

  for (const { month, rows } of grouped) {
    result.set(month, buildAttendanceLogged(rows, projectById));
  }
  return result;
}
