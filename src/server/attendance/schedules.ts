import { isDateValue } from "@/src/lib/date-values";
import { eachDateValue, shiftDateValue } from "@/src/lib/leave-days";
import {
  isEmployedOn,
  isWorkSchedulePreset,
  periodsOverlap,
  type SchedulePeriod,
  type WorkSchedulePresetValue,
} from "@/src/lib/work-schedules";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { listTransferredDays } from "@/src/server/leave/transferred-workdays";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking/dates";
import { lockMemberRow } from "@/src/server/time-tracking/leave-guard";

/**
 * Employment schedules: an employee's contracted weekly pattern over inclusive date ranges, and
 * with it the employment record itself. A date no period covers is a date the person is not
 * employed, so leave cannot be recorded on it and the attendance record leaves it empty.
 *
 * Every write takes the member row lock leave and time entries share, because a schedule change
 * re-counts that member's leave and must not race a leave being recorded.
 */

export type ScheduleErrorCode =
  | "INVALID_RANGE"
  | "INVALID_PRESET"
  | "OVERLAP"
  | "EMPLOYEE_REQUIRED"
  | "LEAVE_OUTSIDE"
  | "NOT_FOUND";

export class ScheduleError extends Error {
  readonly code: ScheduleErrorCode;
  /** For `LEAVE_OUTSIDE`: the live leaves that would fall outside employment. */
  readonly leaves: Array<{ id: string; startDate: string; endDate: string }>;

  constructor(
    message: string,
    code: ScheduleErrorCode,
    leaves: Array<{ id: string; startDate: string; endDate: string }> = [],
  ) {
    super(message);
    this.name = "ScheduleError";
    this.code = code;
    this.leaves = leaves;
  }
}

export type SchedulePeriodRow = SchedulePeriod & {
  id: string;
  needsReview: boolean;
};

type Client = Prisma.TransactionClient | typeof prisma;

const periodSelect = {
  id: true,
  memberId: true,
  preset: true,
  validFrom: true,
  validTo: true,
  needsReview: true,
} satisfies Prisma.EmploymentScheduleSelect;

type PeriodRecord = Prisma.EmploymentScheduleGetPayload<{ select: typeof periodSelect }>;

function toRow(record: PeriodRecord): SchedulePeriodRow & { memberId: string } {
  return {
    id: record.id,
    memberId: record.memberId,
    preset: record.preset,
    validFrom: formatDateOnly(record.validFrom),
    validTo: record.validTo ? formatDateOnly(record.validTo) : null,
    needsReview: record.needsReview,
  };
}

/**
 * Every period of the given members, oldest first, keyed by member id. Each carries the company's
 * transferred workdays, so `scheduleSlotOn` answers with them applied.
 */
export async function listSchedulePeriods(
  memberIds: readonly string[],
  client: Client = prisma,
): Promise<Map<string, SchedulePeriodRow[]>> {
  const result = new Map<string, SchedulePeriodRow[]>(memberIds.map((id) => [id, []]));
  if (memberIds.length === 0) return result;

  const [records, transferredDays] = await Promise.all([
    client.employmentSchedule.findMany({
      where: { memberId: { in: [...memberIds] } },
      orderBy: [{ memberId: "asc" }, { validFrom: "asc" }],
      select: periodSelect,
    }),
    listTransferredDays(),
  ]);

  for (const record of records) {
    const { memberId, ...row } = toRow(record);
    result.get(memberId)?.push(transferredDays.length ? { ...row, transferredDays } : row);
  }

  return result;
}

/** One member's periods, oldest first. */
export async function getSchedulePeriods(memberId: string, client: Client = prisma) {
  return (await listSchedulePeriods([memberId], client)).get(memberId) ?? [];
}

/** Employees whose backfilled period an admin has not saved yet. */
export async function listMembersWithUnreviewedSchedule() {
  const rows = await prisma.employmentSchedule.findMany({
    where: { needsReview: true, member: { deletedAt: null, status: { not: "DELETED" } } },
    distinct: ["memberId"],
    select: { member: { select: { id: true, displayName: true } } },
  });
  return rows.map(({ member }) => ({ id: member.id, name: member.displayName }));
}

type PeriodInput = {
  preset: WorkSchedulePresetValue;
  validFrom: string;
  validTo: string | null;
};

type ActorInput = {
  actorMemberId: string;
  requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
};

function assertPeriodShape(input: PeriodInput) {
  if (!isWorkSchedulePreset(input.preset)) {
    throw new ScheduleError("Choose a work schedule.", "INVALID_PRESET");
  }
  if (!isDateValue(input.validFrom) || (input.validTo !== null && !isDateValue(input.validTo))) {
    throw new ScheduleError("Choose valid dates.", "INVALID_RANGE");
  }
  if (input.validTo !== null && input.validTo < input.validFrom) {
    throw new ScheduleError("The period must end on or after its first day.", "INVALID_RANGE");
  }
}

function assertNoOverlap(periods: readonly PeriodInput[]) {
  for (let i = 0; i < periods.length; i += 1) {
    for (let j = i + 1; j < periods.length; j += 1) {
      if (periodsOverlap(periods[i]!, periods[j]!)) {
        throw new ScheduleError("This overlaps another work schedule period.", "OVERLAP");
      }
    }
  }
}

/**
 * Refuses a set of periods that would leave any live leave day outside employment, naming the
 * leaves so the admin knows what to move or delete first.
 */
async function assertLeaveStaysEmployed(
  tx: Prisma.TransactionClient,
  memberId: string,
  periods: readonly SchedulePeriod[],
) {
  const leaves = await tx.leave.findMany({
    where: { memberId, deletedAt: null },
    orderBy: { startDate: "asc" },
    select: { id: true, startDate: true, endDate: true },
  });
  const stranded = leaves
    .map((leave) => ({
      id: leave.id,
      startDate: formatDateOnly(leave.startDate),
      endDate: formatDateOnly(leave.endDate),
    }))
    .filter((leave) =>
      eachDateValue(leave.startDate, leave.endDate).some((day) => !isEmployedOn(periods, day)),
    );

  if (stranded.length > 0) {
    throw new ScheduleError(
      "Some recorded leave would fall outside employment.",
      "LEAVE_OUTSIDE",
      stranded,
    );
  }
}

async function assertEmployee(tx: Prisma.TransactionClient, memberId: string) {
  const member = await tx.member.findFirst({
    where: { id: memberId, deletedAt: null, status: { not: "DELETED" } },
    select: { currentProfile: true },
  });
  if (!member || member.currentProfile !== "EMPLOYEE") {
    throw new ScheduleError("Only employees have a work schedule.", "EMPLOYEE_REQUIRED");
  }
}

function snapshot(period: PeriodInput) {
  return { preset: period.preset, validFrom: period.validFrom, validTo: period.validTo };
}

/** Starts a period: the first one, or a new one after a gap (re-hiring). */
export async function createSchedulePeriod(
  input: PeriodInput & ActorInput & { memberId: string },
  deps: { now?: Date } = {},
) {
  assertPeriodShape(input);
  const now = deps.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    await lockMemberRow(tx, input.memberId);
    await assertEmployee(tx, input.memberId);
    const existing = await getSchedulePeriods(input.memberId, tx);
    const next = [...existing, input];
    assertNoOverlap(next);

    const created = await tx.employmentSchedule.create({
      data: {
        memberId: input.memberId,
        preset: input.preset,
        validFrom: parseDateOnly(input.validFrom),
        validTo: input.validTo ? parseDateOnly(input.validTo) : null,
        createdByMemberId: input.actorMemberId,
        updatedByMemberId: input.actorMemberId,
        createdAt: now,
        updatedAt: now,
      },
      select: { id: true },
    });

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "employment_schedule.created",
        targetType: "member",
        targetId: input.memberId,
        after: { periodId: created.id, ...snapshot(input) },
        ...input.requestMetadata,
        createdAt: now,
      },
    });

    return { periodId: created.id };
  });
}

/**
 * Corrects a period in place: its dates, its preset, or ending it (setting `validTo` when someone
 * leaves). Saving clears the backfill's review flag.
 */
export async function updateSchedulePeriod(
  input: PeriodInput & ActorInput & { periodId: string },
  deps: { now?: Date } = {},
) {
  assertPeriodShape(input);
  const now = deps.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    const target = await tx.employmentSchedule.findUnique({
      where: { id: input.periodId },
      select: periodSelect,
    });
    if (!target) throw new ScheduleError("Work schedule period not found.", "NOT_FOUND");

    await lockMemberRow(tx, target.memberId);
    const existing = await getSchedulePeriods(target.memberId, tx);
    const next = [...existing.filter((period) => period.id !== target.id), input];
    assertNoOverlap(next);
    await assertLeaveStaysEmployed(tx, target.memberId, next);

    await tx.employmentSchedule.update({
      where: { id: target.id },
      data: {
        preset: input.preset,
        validFrom: parseDateOnly(input.validFrom),
        validTo: input.validTo ? parseDateOnly(input.validTo) : null,
        needsReview: false,
        updatedByMemberId: input.actorMemberId,
        updatedAt: now,
      },
    });

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "employment_schedule.updated",
        targetType: "member",
        targetId: target.memberId,
        before: { periodId: target.id, ...snapshot(toRow(target)) },
        after: { periodId: target.id, ...snapshot(input) },
        ...input.requestMetadata,
        createdAt: now,
      },
    });

    return { periodId: target.id };
  });
}

/**
 * Switches to a new preset from a date: the open period ends the day before and a new open one
 * starts. When the date is the open period's own first day, that period is changed in place
 * instead, so no zero-length period is left behind.
 */
export async function changeScheduleFrom(
  input: ActorInput & { memberId: string; preset: WorkSchedulePresetValue; from: string },
  deps: { now?: Date } = {},
) {
  assertPeriodShape({ preset: input.preset, validFrom: input.from, validTo: null });
  const now = deps.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    await lockMemberRow(tx, input.memberId);
    await assertEmployee(tx, input.memberId);
    const existing = await getSchedulePeriods(input.memberId, tx);
    const open = existing.find((period) => period.validTo === null);

    if (!open || input.from < open.validFrom) {
      throw new ScheduleError(
        "A change needs an open period that starts on or before the date.",
        "INVALID_RANGE",
      );
    }

    const inPlace = input.from === open.validFrom;
    const next: SchedulePeriod[] = inPlace
      ? existing.map((period) =>
          period.id === open.id ? { ...period, preset: input.preset } : period,
        )
      : [
          ...existing.map((period) =>
            period.id === open.id ? { ...period, validTo: shiftDateValue(input.from, -1) } : period,
          ),
          { preset: input.preset, validFrom: input.from, validTo: null },
        ];
    assertNoOverlap(next);

    if (inPlace) {
      await tx.employmentSchedule.update({
        where: { id: open.id },
        data: {
          preset: input.preset,
          needsReview: false,
          updatedByMemberId: input.actorMemberId,
          updatedAt: now,
        },
      });
    } else {
      await tx.employmentSchedule.update({
        where: { id: open.id },
        data: {
          validTo: parseDateOnly(shiftDateValue(input.from, -1)),
          needsReview: false,
          updatedByMemberId: input.actorMemberId,
          updatedAt: now,
        },
      });
      await tx.employmentSchedule.create({
        data: {
          memberId: input.memberId,
          preset: input.preset,
          validFrom: parseDateOnly(input.from),
          createdByMemberId: input.actorMemberId,
          updatedByMemberId: input.actorMemberId,
          createdAt: now,
          updatedAt: now,
        },
      });
    }

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "employment_schedule.changed",
        targetType: "member",
        targetId: input.memberId,
        before: snapshot(open),
        after: { preset: input.preset, from: input.from, inPlace },
        ...input.requestMetadata,
        createdAt: now,
      },
    });

    return { inPlace };
  });
}

/** Removes a period entered by mistake. Refused while leave depends on it. */
export async function deleteSchedulePeriod(
  input: ActorInput & { periodId: string },
  deps: { now?: Date } = {},
) {
  const now = deps.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    const target = await tx.employmentSchedule.findUnique({
      where: { id: input.periodId },
      select: periodSelect,
    });
    if (!target) throw new ScheduleError("Work schedule period not found.", "NOT_FOUND");

    await lockMemberRow(tx, target.memberId);
    const existing = await getSchedulePeriods(target.memberId, tx);
    await assertLeaveStaysEmployed(
      tx,
      target.memberId,
      existing.filter((period) => period.id !== target.id),
    );

    await tx.employmentSchedule.delete({ where: { id: target.id } });
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "employment_schedule.deleted",
        targetType: "member",
        targetId: target.memberId,
        before: { periodId: target.id, ...snapshot(toRow(target)) },
        ...input.requestMetadata,
        createdAt: now,
      },
    });

    return { periodId: target.id };
  });
}

/**
 * Ends the open period the day before `from`, inside a caller's transaction. Used when a member
 * stops being an employee (a profile transition to contractor). A period that would start on or
 * after `from` is removed instead, since it never begins.
 */
export async function endScheduleForProfileChange(
  tx: Prisma.TransactionClient,
  input: { memberId: string; from: string; actorMemberId: string; now: Date },
) {
  await lockMemberRow(tx, input.memberId);
  const lastDay = shiftDateValue(input.from, -1);
  const periods = await getSchedulePeriods(input.memberId, tx);
  // The same rule every other schedule write keeps: no live leave may end up outside employment,
  // or its days would silently drop out of the allowance.
  await assertLeaveStaysEmployed(
    tx,
    input.memberId,
    periods
      .filter((period) => period.validFrom <= lastDay)
      .map((period) =>
        period.validTo === null || period.validTo > lastDay
          ? { ...period, validTo: lastDay }
          : period,
      ),
  );

  for (const period of periods) {
    if (period.validFrom > lastDay) {
      await tx.employmentSchedule.delete({ where: { id: period.id } });
    } else if (period.validTo === null || period.validTo > lastDay) {
      await tx.employmentSchedule.update({
        where: { id: period.id },
        data: {
          validTo: parseDateOnly(lastDay),
          updatedByMemberId: input.actorMemberId,
          updatedAt: input.now,
        },
      });
    } else {
      continue;
    }

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "employment_schedule.ended",
        targetType: "member",
        targetId: input.memberId,
        before: { periodId: period.id, ...snapshot(period) },
        after: { reason: "profile_change", lastDay },
        createdAt: input.now,
      },
    });
  }
}

/**
 * Opens a full-time period from `from`, flagged for review, when a member becomes an employee and
 * no period covers that date yet. The admin then sets the real preset and start date.
 */
export async function startScheduleForProfileChange(
  tx: Prisma.TransactionClient,
  input: { memberId: string; from: string; actorMemberId: string; now: Date },
) {
  await lockMemberRow(tx, input.memberId);
  const periods = await getSchedulePeriods(input.memberId, tx);
  if (periods.some((period) => periodsOverlap(period, { validFrom: input.from, validTo: null }))) {
    return;
  }

  const created = await tx.employmentSchedule.create({
    data: {
      memberId: input.memberId,
      preset: "FULL_40",
      validFrom: parseDateOnly(input.from),
      needsReview: true,
      createdByMemberId: input.actorMemberId,
      updatedByMemberId: input.actorMemberId,
      createdAt: input.now,
      updatedAt: input.now,
    },
    select: { id: true },
  });

  await tx.auditLog.create({
    data: {
      actorMemberId: input.actorMemberId,
      action: "employment_schedule.created",
      targetType: "member",
      targetId: input.memberId,
      after: { periodId: created.id, preset: "FULL_40", validFrom: input.from, validTo: null },
      createdAt: input.now,
    },
  });
}

/**
 * The first period, written with an invitation. A re-invited member who already has periods keeps
 * them: their history is not the invite form's to rewrite.
 */
export async function openInitialSchedule(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    preset: WorkSchedulePresetValue;
    startDate: string;
    actorMemberId: string;
    now: Date;
  },
) {
  assertPeriodShape({ preset: input.preset, validFrom: input.startDate, validTo: null });
  const existing = await tx.employmentSchedule.count({ where: { memberId: input.memberId } });
  if (existing > 0) return;

  const created = await tx.employmentSchedule.create({
    data: {
      memberId: input.memberId,
      preset: input.preset,
      validFrom: parseDateOnly(input.startDate),
      createdByMemberId: input.actorMemberId,
      updatedByMemberId: input.actorMemberId,
      createdAt: input.now,
      updatedAt: input.now,
    },
    select: { id: true },
  });

  await tx.auditLog.create({
    data: {
      actorMemberId: input.actorMemberId,
      action: "employment_schedule.created",
      targetType: "member",
      targetId: input.memberId,
      after: {
        periodId: created.id,
        preset: input.preset,
        validFrom: input.startDate,
        validTo: null,
      },
      createdAt: input.now,
    },
  });
}
