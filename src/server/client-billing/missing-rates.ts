import { findPeriodOn } from "@/src/lib/rate-periods";
import { prisma } from "@/src/server/db/client";

import { addMonthsToDay, parseDay, toIsoDay } from "./values";

type MissingRateDb = Pick<typeof prisma, "projectAssignment" | "timeEntry">;

/**
 * Billable time on hourly client projects that no client rate covers, by assignment. Day by day,
 * because a rate that starts in the middle of a month leaves the days before it without one. A
 * declared month sits on its 1st even when the person joined later, so it is looked up on their first
 * day instead: no rate can be expected to reach back before that.
 */
export async function listUncoveredMinutes(
  range: { from: string; to: string },
  deps: { db?: MissingRateDb } = {},
): Promise<Map<string, number>> {
  const db = deps.db ?? prisma;
  const days = await db.timeEntry.groupBy({
    by: ["projectAssignmentId", "localDate", "source"],
    where: {
      deletedAt: null,
      billable: true,
      localDate: { gte: parseDay(range.from), lte: parseDay(range.to) },
      project: { isInternal: false, billingType: "HOURLY" },
    },
    _sum: { durationMinutes: true },
  });
  const assignmentIds = [...new Set(days.map((day) => day.projectAssignmentId))];
  if (assignmentIds.length === 0) return new Map();

  const assignments = await db.projectAssignment.findMany({
    where: { id: { in: assignmentIds } },
    select: {
      id: true,
      validFrom: true,
      clientRates: { select: { id: true, validFrom: true, validTo: true } },
    },
  });
  const byId = new Map(
    assignments.map((assignment) => [
      assignment.id,
      {
        firstDay: toIsoDay(assignment.validFrom),
        rates: assignment.clientRates.map((rate) => ({
          id: rate.id,
          validFrom: toIsoDay(rate.validFrom),
          validTo: rate.validTo ? toIsoDay(rate.validTo) : null,
        })),
      },
    ]),
  );
  const uncovered = new Map<string, number>();

  for (const day of days) {
    const minutes = day._sum.durationMinutes ?? 0;
    const assignment = byId.get(day.projectAssignmentId);
    const localDay = toIsoDay(day.localDate);
    const rateDay =
      assignment && day.source === "DECLARED" && localDay < assignment.firstDay
        ? assignment.firstDay
        : localDay;
    if (minutes === 0 || findPeriodOn(assignment?.rates ?? [], rateDay)) continue;
    uncovered.set(day.projectAssignmentId, (uncovered.get(day.projectAssignmentId) ?? 0) + minutes);
  }

  return uncovered;
}

export type MissingClientRateSummary = {
  /** The first day of the month looked at. */
  monthStart: string;
  minutes: number;
  /** People and projects counted together: one person on two projects is two missing rates. */
  assignments: number;
};

/** Last month's hours nobody can put a price on. Null when every one of them has a rate. */
export async function getMissingClientRateSummary(
  today: string,
  deps: { db?: MissingRateDb } = {},
): Promise<MissingClientRateSummary | null> {
  const thisMonth = `${today.slice(0, 7)}-01`;
  const monthStart = addMonthsToDay(thisMonth, -1);
  const lastDay = parseDay(thisMonth);
  lastDay.setUTCDate(0);
  const uncovered = await listUncoveredMinutes({ from: monthStart, to: toIsoDay(lastDay) }, deps);

  if (uncovered.size === 0) return null;

  return {
    monthStart,
    minutes: [...uncovered.values()].reduce((sum, minutes) => sum + minutes, 0),
    assignments: uncovered.size,
  };
}
