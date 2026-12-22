import { cache } from "react";

import { isDateValue } from "@/src/lib/date-values";
import { isWeekendDateValue } from "@/src/lib/leave-days";
import type { TransferredDay } from "@/src/lib/work-schedules";
import { prisma } from "@/src/server/db/client";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";

/**
 * Transferred workdays ("áthelyezett munkanapok"): the Saturdays a yearly decree makes workdays in
 * exchange for a weekday off. Admin-kept, because the holiday API does not publish them.
 *
 * Both halves reach every consumer without being asked for: the day off comes back among the
 * public holidays (`getPublicHolidaysInRange`), and each employee's schedule periods carry the
 * pairs, which is what gives the Saturday its hours (`scheduleSlotOn`). So leave, the allowance, the
 * attendance record and the reminders all follow one list. Authorization is the caller's.
 */

export type TransferredWorkdayErrorCode =
  "INVALID_DATE" | "NOT_A_WEEKEND" | "NOT_A_WEEKDAY" | "HOLIDAY" | "DUPLICATE" | "NOT_FOUND";

export class TransferredWorkdayError extends Error {
  constructor(
    message: string,
    readonly code: TransferredWorkdayErrorCode,
  ) {
    super(message);
    this.name = "TransferredWorkdayError";
  }
}

/** Every pair, by worked date. A handful of rows a year, read once per request. */
export const listTransferredDays = cache(async (): Promise<TransferredDay[]> => {
  const rows = await prisma.transferredWorkday.findMany({
    orderBy: { workedDate: "asc" },
    select: { workedDate: true, restDate: true },
  });
  return rows.map((row) => ({
    workedDate: formatDateOnly(row.workedDate),
    restDate: formatDateOnly(row.restDate),
  }));
});

type ActorInput = {
  actorMemberId: string;
  requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
};

export async function addTransferredWorkday(input: TransferredDay & ActorInput) {
  const { workedDate, restDate } = input;
  if (!isDateValue(workedDate) || !isDateValue(restDate)) {
    throw new TransferredWorkdayError("Choose valid dates.", "INVALID_DATE");
  }
  if (!isWeekendDateValue(workedDate)) {
    throw new TransferredWorkdayError("The worked day must be on a weekend.", "NOT_A_WEEKEND");
  }
  if (isWeekendDateValue(restDate)) {
    throw new TransferredWorkdayError("The day off must be a weekday.", "NOT_A_WEEKDAY");
  }
  const dates = [parseDateOnly(workedDate), parseDateOnly(restDate)];

  await prisma.$transaction(async (tx) => {
    if (await tx.publicHoliday.findFirst({ where: { date: { in: dates } } })) {
      throw new TransferredWorkdayError("One of the days is a public holiday.", "HOLIDAY");
    }
    const { count } = await tx.transferredWorkday.createMany({
      data: [
        {
          workedDate: dates[0]!,
          restDate: dates[1]!,
          createdByMemberId: input.actorMemberId,
        },
      ],
      // Either date already taken: the unique keys decide, so two admins cannot race past a check.
      skipDuplicates: true,
    });
    if (count === 0) {
      throw new TransferredWorkdayError("One of the days is already listed.", "DUPLICATE");
    }
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "transferred_workday.added",
        targetType: "transferred_workday",
        targetId: workedDate,
        after: { workedDate, restDate },
        ...input.requestMetadata,
      },
    });
  });
}

export async function removeTransferredWorkday(input: { workedDate: string } & ActorInput) {
  if (!isDateValue(input.workedDate)) {
    throw new TransferredWorkdayError("Choose valid dates.", "INVALID_DATE");
  }
  const workedDate = parseDateOnly(input.workedDate);

  await prisma.$transaction(async (tx) => {
    const existing = await tx.transferredWorkday.findUnique({ where: { workedDate } });
    if (!existing) throw new TransferredWorkdayError("This pair is not listed.", "NOT_FOUND");

    await tx.transferredWorkday.delete({ where: { workedDate } });
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "transferred_workday.removed",
        targetType: "transferred_workday",
        targetId: input.workedDate,
        before: { workedDate: input.workedDate, restDate: formatDateOnly(existing.restDate) },
        ...input.requestMetadata,
      },
    });
  });
}
