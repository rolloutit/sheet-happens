import { dailyTargetMinutes } from "@/src/lib/daily-target";
import { eachDateValue } from "@/src/lib/leave-days";
import { listSchedulePeriods } from "@/src/server/attendance/schedules";
import { prisma } from "@/src/server/db/client";
import { listTransferredDays } from "@/src/server/leave/transferred-workdays";

import { formatDateOnly, parseDateOnly } from "./dates";

/**
 * The target of each day in `[from, to]` (`YYYY-MM-DD`, inclusive) for one member. `daysOff` holds
 * the public holidays and full-day leaves the caller has already read.
 */
export async function loadDailyTargets(input: {
  memberId: string;
  from: string;
  to: string;
  daysOff: ReadonlySet<string>;
}): Promise<Map<string, number>> {
  const [member, schedules, transferredDays, halfLeaves] = await Promise.all([
    prisma.member.findUnique({
      where: { id: input.memberId },
      select: { currentProfile: true, weeklyTargetMinutes: true },
    }),
    listSchedulePeriods([input.memberId]),
    listTransferredDays(),
    prisma.leave.findMany({
      where: {
        memberId: input.memberId,
        deletedAt: null,
        dayPart: { not: "FULL" },
        startDate: { gte: parseDateOnly(input.from), lte: parseDateOnly(input.to) },
      },
      // A half-day leave is always a single day.
      select: { startDate: true },
    }),
  ]);
  const halves = halfLeaves.map(({ startDate }) => formatDateOnly(startDate));
  // A contractor who used to be an employee keeps the old periods; they no longer bind.
  const schedule =
    member?.currentProfile === "EMPLOYEE" ? (schedules.get(input.memberId) ?? []) : [];

  return new Map(
    eachDateValue(input.from, input.to).map((date) => {
      const halfLeaveCount = halves.filter((half) => half === date).length;
      return [
        date,
        dailyTargetMinutes({
          date,
          schedule,
          weeklyTargetMinutes: member?.weeklyTargetMinutes ?? null,
          transferredDays,
          // A morning and an afternoon leave take the whole day.
          dayOff: input.daysOff.has(date) || halfLeaveCount > 1,
          halfLeave: halfLeaveCount === 1,
        }),
      ];
    }),
  );
}
