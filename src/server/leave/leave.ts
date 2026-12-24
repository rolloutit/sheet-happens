import { createHash, randomUUID } from "node:crypto";

import { isMonthValue } from "@/src/lib/date-values";
import {
  countLeaveWorkdays,
  shiftDateValue,
  type LeaveDayPartValue,
  type LeaveRange,
} from "@/src/lib/leave-days";
import { listSearchParam, type SearchParamValue } from "@/src/lib/search-params";
import type { SchedulePeriod } from "@/src/lib/work-schedules";
import { getSchedulePeriods, listSchedulePeriods } from "@/src/server/attendance/schedules";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import type { LeaveType } from "@/src/server/db/generated/enums";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage";
import {
  addDays,
  formatDateOnly,
  getMonday,
  getMonthEnd,
  getMonthStart,
  getTodayIsoInTimezone,
  parseDateOnly,
} from "@/src/server/time-tracking/dates";

import {
  assessLeaveAllowance,
  loadYearHolidays,
  yearsOf,
  type AllowanceWarning,
} from "./allowance";
import { getPublicHolidaysInRange, type PublicHolidayValue } from "./holidays";
import {
  assertLeaveRangeShape,
  sickNoteRequired,
  type AllowanceOverage,
  LeaveError,
  validateLeaveAttachment,
  validateLeaveInput,
  type LeaveAttachmentInput,
} from "./leave-rules";

/**
 * Employee leave: who is away when, recorded by the employee and bookkept by the admin.
 *
 * There is no approval. A leave is valid the moment it is recorded; the admin's only workflow
 * state is `hrProcessedAt`, a private tick for "entered into the HR system". Employees record
 * their own leave from yesterday on, add a sick note, and cancel their own leave while it starts
 * yesterday or later; every edit is the admin's, and an admin can also record and delete leave for
 * an employee, for any date.
 *
 * Workdays come from the member's work schedule, and vacation is checked against the yearly
 * allowance (see `allowance.ts`). An admin may go over it after confirming; an employee may not.
 *
 * What a viewer sees is decided here, not in the UI: colleagues see that someone is away, never
 * why, and never the note or the attachment.
 */

const LEAVE_SIGNED_URL_TTL_SECONDS = 5 * 60;
const ADMIN_PAGE_SIZE = 50;

export type LeaveRequestMetadata = {
  ipAddress?: string | null;
  userAgent?: string | null;
};

export type LeaveViewer = {
  memberId: string;
  isAdmin: boolean;
};

export type LeaveKind = "vacation" | "sick" | "absent";

export type LeaveItem = {
  id: string;
  memberId: string;
  memberName: string;
  kind: LeaveKind;
  dayPart: LeaveDayPartValue;
  startDate: string;
  endDate: string;
  workdays: number;
  isOwn: boolean;
  note: string | null;
  attachment: { filename: string } | null;
};

export type LeaveWriteResult = {
  leaveId: string;
  workdays: number;
  /** Shown to the user as warnings: the allowance could not be checked for these years. */
  warnings: AllowanceWarning[];
};

export type AdminLeaveRow = LeaveItem & {
  kind: "vacation" | "sick";
  memberEmail: string;
  createdAt: Date;
  hrProcessedAt: Date | null;
  hrProcessedByName: string | null;
};

export type LeaveFormInput = {
  type: LeaveType;
  startDate: string;
  endDate: string;
  dayPart: LeaveDayPartValue;
  note: string | null;
};

const leaveItemSelect = {
  id: true,
  memberId: true,
  type: true,
  dayPart: true,
  startDate: true,
  endDate: true,
  note: true,
  member: { select: { displayName: true, email: true } },
  attachmentDocument: { select: { originalFilename: true, deletedAt: true } },
} satisfies Prisma.LeaveSelect;

type LeaveItemRecord = Prisma.LeaveGetPayload<{ select: typeof leaveItemSelect }>;

const liveEmployee = {
  currentProfile: "EMPLOYEE",
  deletedAt: null,
  status: { not: "DELETED" },
} satisfies Prisma.MemberWhereInput;

/** The first day an employee may still record leave for: yesterday, in their own time zone. */
export function getLeaveEarliestStartDate(timezone: string, now = new Date()) {
  return shiftDateValue(getTodayIsoInTimezone(timezone, now), -1);
}

/**
 * The first day an employee may still record sick leave for: the first of last month, in their
 * own time zone. The sick note arrives once the illness is over, so the leave often gets recorded
 * afterwards; payroll for last month is still open then, anything older is the admin's.
 */
export function getSickLeaveEarliestStartDate(timezone: string, now = new Date()) {
  const today = getTodayIsoInTimezone(timezone, now);
  const year = Number.parseInt(today.slice(0, 4), 10);
  const month = Number.parseInt(today.slice(5, 7), 10);
  const previous = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  return `${previous.year}-${String(previous.month).padStart(2, "0")}-01`;
}

type CreateLeaveInput = LeaveFormInput & {
  memberId: string;
  file?: LeaveAttachmentInput | null;
  requestMetadata?: LeaveRequestMetadata;
};

/** What an admin confirmed going over the allowance by, per year; ignored for employees. */
type AdminOverride = { confirmedOverage?: readonly AllowanceOverage[] | null };

/** An employee recording their own leave, from yesterday on. */
export function createLeave(
  input: CreateLeaveInput,
  deps: { storage?: ObjectStorage; now?: Date } = {},
) {
  return recordLeave(
    { ...input, actorMemberId: input.memberId, adminCorrection: false, confirmedOverage: null },
    deps,
  );
}

/**
 * An admin recording leave for an employee: any date, like an admin edit, but still no overlap,
 * at least one workday and no logged time underneath.
 */
export function createLeaveForAdmin(
  input: CreateLeaveInput & AdminOverride & { actorMemberId: string },
  deps: { storage?: ObjectStorage; now?: Date } = {},
) {
  return recordLeave({ ...input, adminCorrection: true }, deps);
}

async function recordLeave(
  input: CreateLeaveInput & AdminOverride & { actorMemberId: string; adminCorrection: boolean },
  deps: { storage?: ObjectStorage; now?: Date },
): Promise<LeaveWriteResult> {
  const now = deps.now ?? new Date();
  const member = await prisma.member.findFirst({
    where: { id: input.memberId, ...liveEmployee, status: "ACTIVE" },
    select: { id: true, timezone: true },
  });

  if (!member) {
    throw new LeaveError("Only employees can record leave.", "EMPLOYEE_REQUIRED");
  }

  if (input.file && input.type !== "SICK") {
    throw new LeaveError("Only sick leave takes a sick note.", "ATTACHMENT_SICK_ONLY");
  }

  const contentType = input.file ? validateLeaveAttachment(input.file) : null;
  const earliestStartDate = input.adminCorrection
    ? null
    : input.type === "SICK"
      ? getSickLeaveEarliestStartDate(member.timezone, now)
      : getLeaveEarliestStartDate(member.timezone, now);
  assertLeaveRangeShape({ ...input, earliestStartDate });
  if (
    !input.file &&
    sickNoteRequired({
      type: input.type,
      endDate: input.endDate,
      today: getTodayIsoInTimezone(member.timezone, now),
      actorIsAdmin: input.adminCorrection,
    })
  ) {
    throw new LeaveError("A sick leave that is over needs its sick note.", "SICK_NOTE_REQUIRED");
  }
  // Whole years, since the allowance check counts every leave of each year the dates touch.
  const holidaysByYear = await loadYearHolidays(yearsOf(input));
  const holidays = flattenHolidays(holidaysByYear);
  // Fails fast before the upload; repeated inside the transaction against a locked member row.
  validateLeaveInput({
    ...input,
    holidayDates: holidays,
    earliestStartDate,
    existing: [],
    schedule: await getSchedulePeriods(member.id),
  });

  const leaveId = randomUUID();
  const stored =
    input.file && contentType
      ? await putAttachment(input.file, contentType, {
          memberId: member.id,
          leaveId,
          storage: deps.storage,
        })
      : null;

  try {
    return await prisma.$transaction(async (tx) => {
      await lockMember(tx, member.id);
      const schedule = await getSchedulePeriods(member.id, tx);
      const counted = validateLeaveInput({
        ...input,
        holidayDates: holidays,
        earliestStartDate,
        existing: await listLiveRanges(tx, member.id),
        schedule,
      });
      await assertNoTimeEntriesOnLeaveDays(tx, member.id, input);
      const allowance = await assessLeaveAllowance(tx, {
        memberId: member.id,
        leave: input,
        schedule,
        holidaysByYear,
        actorIsAdmin: input.adminCorrection,
        confirmedOverage: input.adminCorrection ? input.confirmedOverage : null,
      });

      const document = stored
        ? await tx.document.create({
            data: buildDocumentData(stored, member.id, input.actorMemberId, now),
            select: { id: true },
          })
        : null;

      const leave = await tx.leave.create({
        data: {
          id: leaveId,
          memberId: member.id,
          type: input.type,
          startDate: parseDateOnly(input.startDate),
          endDate: parseDateOnly(input.endDate),
          dayPart: input.dayPart,
          note: input.note,
          attachmentDocumentId: document?.id ?? null,
          createdByMemberId: input.actorMemberId,
          createdAt: now,
        },
        select: { id: true },
      });

      await tx.auditLog.create({
        data: {
          actorMemberId: input.actorMemberId,
          action: "leave.created",
          targetType: "leave",
          targetId: leave.id,
          after: {
            // The notification dispatcher reads the employee from here to tell them when someone
            // else recorded their leave.
            memberId: member.id,
            ...auditSnapshot(input),
            workdays: counted.workdays,
            documentId: document?.id ?? null,
            ...allowanceAudit(allowance),
          },
          ...input.requestMetadata,
          createdAt: now,
        },
      });

      return { leaveId: leave.id, workdays: counted.workdays, warnings: allowance.warnings };
    });
  } catch (error) {
    if (stored) await stored.storage.deleteObject(stored.ref).catch(() => undefined);
    throw error;
  }
}

/**
 * An admin correction: any date, any type, but every rule re-runs after the member lock, the
 * allowance included. A change to the dates, the day part or the type clears the HR tick, so the
 * leave shows up as "to register" again.
 */
export async function updateLeaveForAdmin(
  input: LeaveFormInput &
    AdminOverride & {
      leaveId: string;
      actorMemberId: string;
      requestMetadata?: LeaveRequestMetadata;
    },
  deps: { now?: Date } = {},
): Promise<LeaveWriteResult> {
  const now = deps.now ?? new Date();
  assertLeaveRangeShape({ ...input, earliestStartDate: null });
  const holidaysByYear = await loadYearHolidays(yearsOf(input));
  const holidays = flattenHolidays(holidaysByYear);
  const owner = await prisma.leave.findFirst({
    where: { id: input.leaveId, deletedAt: null },
    select: { memberId: true },
  });
  if (!owner) throw new LeaveError("Leave not found.", "NOT_FOUND");

  return prisma.$transaction(async (tx) => {
    // Everything below is read after the lock, so a concurrent write for the same member cannot
    // slip between the checks and the update.
    await lockMember(tx, owner.memberId);
    const existing = await tx.leave.findFirst({
      where: { id: input.leaveId, deletedAt: null },
      select: {
        id: true,
        memberId: true,
        type: true,
        startDate: true,
        endDate: true,
        dayPart: true,
        note: true,
        attachmentDocumentId: true,
        hrProcessedAt: true,
      },
    });

    if (!existing || existing.memberId !== owner.memberId) {
      throw new LeaveError("Leave not found.", "NOT_FOUND");
    }
    // A sick note is health data; it must not stay attached to what is now a vacation, and
    // deleting it as a side effect of an edit would be a surprise. The admin removes it first.
    if (input.type !== "SICK" && existing.attachmentDocumentId) {
      throw new LeaveError(
        "Remove the sick note before changing this leave to vacation.",
        "SICK_NOTE_ATTACHED",
      );
    }

    const schedule = await getSchedulePeriods(existing.memberId, tx);
    const counted = validateLeaveInput({
      ...input,
      holidayDates: holidays,
      earliestStartDate: null,
      existing: await listLiveRanges(tx, existing.memberId, existing.id),
      schedule,
    });
    await assertNoTimeEntriesOnLeaveDays(tx, existing.memberId, input);
    const allowance = await assessLeaveAllowance(tx, {
      memberId: existing.memberId,
      leave: input,
      excludeLeaveId: existing.id,
      schedule,
      holidaysByYear,
      actorIsAdmin: true,
      confirmedOverage: input.confirmedOverage,
    });

    const before = {
      type: existing.type,
      startDate: formatDateOnly(existing.startDate),
      endDate: formatDateOnly(existing.endDate),
      dayPart: existing.dayPart,
      note: existing.note,
    };
    const changedFields = (["type", "startDate", "endDate", "dayPart"] as const).filter(
      (field) => before[field] !== input[field],
    );
    const resetHr = existing.hrProcessedAt !== null && changedFields.length > 0;

    // The note check above is a plain read, and uploads do not take the member lock; repeating it
    // in the update closes the window in which a sick note lands on what this edit makes a vacation.
    const updated = await tx.leave.updateMany({
      where: {
        id: existing.id,
        deletedAt: null,
        ...(input.type === "SICK" ? {} : { attachmentDocumentId: null }),
      },
      data: {
        type: input.type,
        startDate: parseDateOnly(input.startDate),
        endDate: parseDateOnly(input.endDate),
        dayPart: input.dayPart,
        note: input.note,
        updatedAt: now,
        ...(resetHr ? { hrProcessedAt: null, hrProcessedByMemberId: null } : {}),
      },
    });
    if (updated.count === 0) {
      // A delete does not take the member lock, so the leave may also have gone meanwhile.
      const live = await tx.leave.findFirst({
        where: { id: existing.id, deletedAt: null },
        select: { id: true },
      });
      throw live
        ? new LeaveError(
            "Remove the sick note before changing this leave to vacation.",
            "SICK_NOTE_ATTACHED",
          )
        : new LeaveError("Leave not found.", "NOT_FOUND");
    }

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "leave.updated",
        targetType: "leave",
        targetId: existing.id,
        // `memberId` on both sides: the dispatcher reads the employee from it.
        before: { memberId: existing.memberId, ...auditSnapshot(before) },
        after: {
          memberId: existing.memberId,
          ...auditSnapshot(input),
          workdays: counted.workdays,
          ...allowanceAudit(allowance),
        },
        ...input.requestMetadata,
        createdAt: now,
      },
    });
    if (resetHr) {
      await tx.auditLog.create({
        data: {
          actorMemberId: input.actorMemberId,
          action: "leave.hr_reset",
          targetType: "leave",
          targetId: existing.id,
          after: { memberId: existing.memberId, changedFields },
          ...input.requestMetadata,
          createdAt: now,
        },
      });
    }

    return { leaveId: existing.id, workdays: counted.workdays, warnings: allowance.warnings };
  });
}

export function deleteLeaveForAdmin(
  input: { leaveId: string; actorMemberId: string; requestMetadata?: LeaveRequestMetadata },
  deps: { storage?: ObjectStorage; now?: Date } = {},
) {
  return removeLeave({ ...input, ownerOnly: false }, deps);
}

/**
 * An employee cancelling their own leave. Allowed while its first day is yesterday or later in
 * their time zone, the same window as recording, so a mistake can always be undone.
 */
export function cancelOwnLeave(
  input: { leaveId: string; memberId: string; requestMetadata?: LeaveRequestMetadata },
  deps: { storage?: ObjectStorage; now?: Date } = {},
) {
  return removeLeave({ ...input, actorMemberId: input.memberId, ownerOnly: true }, deps);
}

async function removeLeave(
  input: {
    leaveId: string;
    actorMemberId: string;
    ownerOnly: boolean;
    requestMetadata?: LeaveRequestMetadata;
  },
  deps: { storage?: ObjectStorage; now?: Date },
) {
  const now = deps.now ?? new Date();
  const storage = deps.storage ?? getObjectStorage();

  const deleted = await prisma.$transaction(async (tx) => {
    const existing = await tx.leave.findFirst({
      where: {
        id: input.leaveId,
        deletedAt: null,
        ...(input.ownerOnly ? { memberId: input.actorMemberId } : {}),
      },
      select: {
        id: true,
        memberId: true,
        type: true,
        startDate: true,
        endDate: true,
        dayPart: true,
        note: true,
        hrProcessedAt: true,
        member: { select: { timezone: true } },
      },
    });

    if (!existing) throw new LeaveError("Leave not found.", "NOT_FOUND");
    // The cancel window matches the recording window, so a leave the employee could record they can
    // also take back: sick leave reaches back to the first of last month, vacation to yesterday.
    if (
      input.ownerOnly &&
      formatDateOnly(existing.startDate) <
        (existing.type === "SICK"
          ? getSickLeaveEarliestStartDate(existing.member.timezone, now)
          : getLeaveEarliestStartDate(existing.member.timezone, now))
    ) {
      throw new LeaveError("This leave can no longer be cancelled.", "CANCEL_TOO_LATE");
    }

    // The sick note goes with the leave: nothing can reach it once the leave is gone. Read from
    // the update itself, which holds the row, so a note an upload attached a moment ago is caught.
    const { attachmentDocument: note } = await tx.leave.update({
      where: { id: existing.id },
      data: { deletedAt: now, deletedByMemberId: input.actorMemberId },
      select: {
        attachmentDocument: { select: { id: true, storageBucket: true, storageKey: true } },
      },
    });
    if (note) {
      await tx.document.update({
        where: { id: note.id },
        data: { status: "DELETED", deletedAt: now, deletedByMemberId: input.actorMemberId },
        select: { id: true },
      });
    }

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "leave.deleted",
        targetType: "leave",
        targetId: existing.id,
        before: {
          memberId: existing.memberId,
          ...auditSnapshot({
            type: existing.type,
            startDate: formatDateOnly(existing.startDate),
            endDate: formatDateOnly(existing.endDate),
            dayPart: existing.dayPart,
            note: existing.note,
          }),
          attachmentDocumentId: note?.id ?? null,
          hrProcessedAt: existing.hrProcessedAt?.toISOString() ?? null,
        },
        ...input.requestMetadata,
        createdAt: now,
      },
    });

    return { leaveId: existing.id, note };
  });

  if (deleted.note) {
    await storage
      .deleteObject({ bucket: deleted.note.storageBucket, key: deleted.note.storageKey })
      .catch(() => undefined);
  }

  return { leaveId: deleted.leaveId };
}

/**
 * Leave that HR had registered and that was then deleted: HR has to undo it in their own records.
 * Listed until an admin dismisses it.
 */
export async function listCancelledAfterRegistration() {
  const records = await prisma.leave.findMany({
    where: {
      deletedAt: { not: null },
      hrProcessedAt: { not: null },
      hrCancellationDismissedAt: null,
    },
    orderBy: [{ deletedAt: "desc" }, { id: "asc" }],
    take: 100,
    select: {
      id: true,
      type: true,
      startDate: true,
      endDate: true,
      dayPart: true,
      deletedAt: true,
      member: { select: { displayName: true } },
    },
  });

  return records.map((record) => ({
    id: record.id,
    memberName: record.member.displayName,
    kind: record.type === "SICK" ? ("sick" as const) : ("vacation" as const),
    startDate: formatDateOnly(record.startDate),
    endDate: formatDateOnly(record.endDate),
    dayPart: record.dayPart,
    deletedAt: record.deletedAt!,
  }));
}

export async function dismissHrCancellations(
  input: { leaveIds: string[]; actorMemberId: string; requestMetadata?: LeaveRequestMetadata },
  deps: { now?: Date } = {},
) {
  const now = deps.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    const targets = await tx.leave.findMany({
      where: {
        id: { in: input.leaveIds },
        deletedAt: { not: null },
        hrProcessedAt: { not: null },
        hrCancellationDismissedAt: null,
      },
      select: { id: true },
    });
    if (targets.length === 0) return { changed: 0 };

    await tx.leave.updateMany({
      where: { id: { in: targets.map(({ id }) => id) } },
      data: { hrCancellationDismissedAt: now },
    });
    await tx.auditLog.createMany({
      data: targets.map(({ id }) => ({
        actorMemberId: input.actorMemberId,
        action: "leave.hr_cancellation_dismissed",
        targetType: "leave",
        targetId: id,
        ...input.requestMetadata,
        createdAt: now,
      })),
    });

    return { changed: targets.length };
  });
}

/** Ticks or unticks "entered into HR" on several leaves at once; unchanged ones are skipped. */
export async function setLeaveHrProcessed(
  input: {
    leaveIds: string[];
    processed: boolean;
    actorMemberId: string;
    requestMetadata?: LeaveRequestMetadata;
  },
  deps: { now?: Date } = {},
) {
  const now = deps.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    const targets = await tx.leave.findMany({
      where: {
        id: { in: input.leaveIds },
        deletedAt: null,
        hrProcessedAt: input.processed ? null : { not: null },
      },
      select: { id: true },
    });

    if (targets.length === 0) return { changed: 0 };

    await tx.leave.updateMany({
      where: { id: { in: targets.map(({ id }) => id) } },
      data: input.processed
        ? { hrProcessedAt: now, hrProcessedByMemberId: input.actorMemberId }
        : { hrProcessedAt: null, hrProcessedByMemberId: null },
    });

    await tx.auditLog.createMany({
      data: targets.map(({ id }) => ({
        actorMemberId: input.actorMemberId,
        action: input.processed ? "leave.hr_processed" : "leave.hr_unprocessed",
        targetType: "leave",
        targetId: id,
        ...input.requestMetadata,
        createdAt: now,
      })),
    });

    return { changed: targets.length };
  });
}

/**
 * Adds or replaces the sick note on a sick leave. Open to the owner at any time, also once the
 * month is over, because the paper usually arrives after the illness.
 */
export async function uploadLeaveAttachment(
  input: {
    leaveId: string;
    viewer: LeaveViewer;
    file: LeaveAttachmentInput;
    requestMetadata?: LeaveRequestMetadata;
  },
  deps: { storage?: ObjectStorage; now?: Date } = {},
) {
  const now = deps.now ?? new Date();
  const contentType = validateLeaveAttachment(input.file);
  const leave = await prisma.leave.findFirst({
    where: {
      id: input.leaveId,
      deletedAt: null,
      ...(input.viewer.isAdmin ? {} : { memberId: input.viewer.memberId }),
    },
    select: { id: true, memberId: true, type: true },
  });

  if (!leave) throw new LeaveError("Leave not found.", "NOT_FOUND");
  if (leave.type !== "SICK") {
    throw new LeaveError("Only sick leave takes a sick note.", "ATTACHMENT_SICK_ONLY");
  }

  const stored = await putAttachment(input.file, contentType, {
    memberId: leave.memberId,
    leaveId: leave.id,
    storage: deps.storage,
  });

  try {
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.leave.findUniqueOrThrow({
        where: { id: leave.id },
        select: {
          attachmentDocument: {
            select: { id: true, storageBucket: true, storageKey: true, originalFilename: true },
          },
        },
      });
      const document = await tx.document.create({
        data: buildDocumentData(stored, leave.memberId, input.viewer.memberId, now),
        select: { id: true },
      });

      // The checks above ran before the upload, so they are repeated in the update itself: an
      // admin may have deleted the leave or changed it to vacation while the file was in flight.
      const attached = await tx.leave.updateMany({
        where: { id: leave.id, deletedAt: null, type: "SICK" },
        data: { attachmentDocumentId: document.id },
      });
      if (attached.count === 0) {
        const changed = await tx.leave.findFirst({
          where: { id: leave.id, deletedAt: null },
          select: { id: true },
        });
        throw changed
          ? new LeaveError("Only sick leave takes a sick note.", "ATTACHMENT_SICK_ONLY")
          : new LeaveError("Leave not found.", "NOT_FOUND");
      }

      const previous = current.attachmentDocument;
      if (previous) {
        await tx.document.update({
          where: { id: previous.id },
          data: { status: "DELETED", deletedAt: now, deletedByMemberId: input.viewer.memberId },
          select: { id: true },
        });
      }

      await tx.auditLog.create({
        data: {
          actorMemberId: input.viewer.memberId,
          action: "leave.attachment_uploaded",
          targetType: "leave",
          targetId: leave.id,
          after: {
            documentId: document.id,
            originalFilename: input.file.originalFilename,
            byteSize: input.file.byteSize,
            replacesDocumentId: previous?.id ?? null,
          },
          ...input.requestMetadata,
          createdAt: now,
        },
      });

      return { previous, replaced: Boolean(previous) };
    });

    if (result.previous) {
      await stored.storage
        .deleteObject({ bucket: result.previous.storageBucket, key: result.previous.storageKey })
        .catch(() => undefined);
    }

    return { replaced: result.replaced };
  } catch (error) {
    await stored.storage.deleteObject(stored.ref).catch(() => undefined);
    throw error;
  }
}

export async function removeLeaveAttachmentForAdmin(
  input: { leaveId: string; actorMemberId: string; requestMetadata?: LeaveRequestMetadata },
  deps: { storage?: ObjectStorage; now?: Date } = {},
) {
  const now = deps.now ?? new Date();
  const storage = deps.storage ?? getObjectStorage();
  const removed = await prisma.$transaction(async (tx) => {
    const leave = await tx.leave.findFirst({
      where: { id: input.leaveId, deletedAt: null },
      select: {
        id: true,
        attachmentDocument: {
          select: { id: true, storageBucket: true, storageKey: true, originalFilename: true },
        },
      },
    });

    if (!leave?.attachmentDocument) throw new LeaveError("Leave not found.", "NOT_FOUND");

    await tx.leave.update({
      where: { id: leave.id },
      data: { attachmentDocumentId: null },
      select: { id: true },
    });
    await tx.document.update({
      where: { id: leave.attachmentDocument.id },
      data: { status: "DELETED", deletedAt: now, deletedByMemberId: input.actorMemberId },
      select: { id: true },
    });
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "leave.attachment_removed",
        targetType: "leave",
        targetId: leave.id,
        before: {
          documentId: leave.attachmentDocument.id,
          originalFilename: leave.attachmentDocument.originalFilename,
        },
        ...input.requestMetadata,
        createdAt: now,
      },
    });

    return leave.attachmentDocument;
  });

  await storage
    .deleteObject({ bucket: removed.storageBucket, key: removed.storageKey })
    .catch(() => undefined);
}

/** A short-lived signed URL to the sick note, for its owner or an admin only. */
export async function createLeaveAttachmentReadUrl(
  input: {
    leaveId: string;
    viewer: LeaveViewer;
    disposition: "inline" | "attachment";
    requestMetadata?: LeaveRequestMetadata;
  },
  deps: { storage?: ObjectStorage; now?: Date } = {},
) {
  const storage = deps.storage ?? getObjectStorage();
  const now = deps.now ?? new Date();
  const leave = await prisma.leave.findFirst({
    where: {
      id: input.leaveId,
      deletedAt: null,
      ...(input.viewer.isAdmin ? {} : { memberId: input.viewer.memberId }),
      attachmentDocument: { status: "AVAILABLE", deletedAt: null },
    },
    select: {
      id: true,
      attachmentDocument: {
        select: { storageBucket: true, storageKey: true, originalFilename: true },
      },
    },
  });

  if (!leave?.attachmentDocument) throw new LeaveError("Leave not found.", "NOT_FOUND");

  const filename = leave.attachmentDocument.originalFilename.replaceAll(/[\r\n"]/g, "_");
  const url = await storage.getSignedReadUrl({
    bucket: leave.attachmentDocument.storageBucket,
    key: leave.attachmentDocument.storageKey,
    expiresInSeconds: LEAVE_SIGNED_URL_TTL_SECONDS,
    responseContentDisposition: `${input.disposition}; filename="${filename || "sick-note"}"`,
  });

  await prisma.auditLog.create({
    data: {
      actorMemberId: input.viewer.memberId,
      action: "leave.attachment_read",
      targetType: "leave",
      targetId: leave.id,
      after: { disposition: input.disposition },
      ...input.requestMetadata,
      createdAt: now,
    },
  });

  return url;
}

export type LeaveCalendarResult = {
  monthStart: string;
  gridStart: string;
  gridEnd: string;
  holidays: PublicHolidayValue[];
  items: LeaveItem[];
  /** The viewer's own leave inside the month, in workdays, split by kind. */
  ownSummary: { vacation: number; sick: number };
};

/**
 * Every employee's leave that touches the month's calendar grid (Monday of the first week to
 * Sunday of the last), already redacted for the viewer.
 */
export async function listLeaveCalendar(input: {
  month: string;
  viewer: LeaveViewer;
  memberIds?: string[];
  types?: LeaveType[];
}): Promise<LeaveCalendarResult> {
  const monthStart = getMonthStart(parseDateOnly(`${input.month.slice(0, 7)}-01`));
  const monthEnd = getMonthEnd(monthStart);
  const gridStart = getMonday(monthStart);
  const gridEnd = addDays(getMonday(monthEnd), 6);
  const [holidays, records] = await Promise.all([
    getPublicHolidaysInRange(formatDateOnly(gridStart), formatDateOnly(gridEnd)),
    prisma.leave.findMany({
      where: {
        deletedAt: null,
        startDate: { lte: gridEnd },
        endDate: { gte: gridStart },
        member: liveEmployee,
        ...(input.memberIds?.length ? { memberId: { in: input.memberIds } } : {}),
        ...(input.types?.length ? { type: { in: input.types } } : {}),
      },
      orderBy: [{ startDate: "asc" }, { member: { displayName: "asc" } }, { id: "asc" }],
      select: leaveItemSelect,
    }),
  ]);
  // A leave can run past the grid, so its workdays need the holidays of its whole range, not only
  // the ones drawn; otherwise a leave into January counts New Year's Day in December's view.
  const [holidayDates, schedules] = await Promise.all([
    getHolidayDatesFor(records),
    schedulesFor(records),
  ]);
  const items = records.map((record) => toLeaveItem(record, input.viewer, holidayDates, schedules));
  const monthFirst = formatDateOnly(monthStart);
  const monthLast = formatDateOnly(monthEnd);
  const ownSummary = { vacation: 0, sick: 0 };

  for (const item of items) {
    if (!item.isOwn || item.kind === "absent") continue;
    ownSummary[item.kind] += countLeaveWorkdays({
      startDate: item.startDate < monthFirst ? monthFirst : item.startDate,
      endDate: item.endDate > monthLast ? monthLast : item.endDate,
      dayPart: item.dayPart,
      holidayDates,
      schedule: schedules.get(item.memberId) ?? [],
    }).workdays;
  }

  return {
    monthStart: monthFirst,
    gridStart: formatDateOnly(gridStart),
    gridEnd: formatDateOnly(gridEnd),
    holidays,
    items,
    ownSummary,
  };
}

/** The member's own leave, newest first, split into what is still ahead and what is past. */
export async function listOwnLeave(input: { memberId: string; today: string }) {
  const records = await prisma.leave.findMany({
    where: { memberId: input.memberId, deletedAt: null },
    orderBy: [{ startDate: "desc" }, { id: "desc" }],
    select: leaveItemSelect,
  });
  const [holidayDates, schedules] = await Promise.all([
    getHolidayDatesFor(records),
    schedulesFor(records),
  ]);
  const viewer = { memberId: input.memberId, isAdmin: false };
  const items = records.map((record) => toLeaveItem(record, viewer, holidayDates, schedules));

  return {
    upcoming: items.filter((item) => item.endDate >= input.today).reverse(),
    past: items.filter((item) => item.endDate < input.today),
  };
}

export type AdminLeaveFilters = {
  month: string | null;
  memberIds: string[];
  types: LeaveType[];
  hr: "all" | "pending" | "processed";
  page: number;
};

export function normalizeAdminLeaveFilters(raw: {
  month?: SearchParamValue;
  member?: SearchParamValue;
  type?: SearchParamValue;
  hr?: SearchParamValue;
  page?: SearchParamValue;
}): AdminLeaveFilters {
  const month = listSearchParam(raw.month).at(0) ?? "";
  const hr = listSearchParam(raw.hr).at(0);
  const page = Number.parseInt(listSearchParam(raw.page).at(0) ?? "", 10);

  return {
    month: isMonthValue(month) ? month : null,
    memberIds: listSearchParam(raw.member).filter((id) => /^[0-9a-f-]{36}$/i.test(id)),
    types: listSearchParam(raw.type)
      .map((type) => type.toUpperCase())
      .filter((type): type is LeaveType => type === "VACATION" || type === "SICK"),
    // The list opens on the work still to do; everything is one explicit `hr=all` away.
    hr: hr === "all" || hr === "processed" ? hr : "pending",
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/**
 * The admin's list. The calendar view raises `pageSize`, since it needs a whole month at once, and
 * passes `range` for the grid's Monday-to-Sunday span: leave that only touches the neighbouring
 * months' days in the first and last row would otherwise be missing from the drawing. The person page
 * asks for the leave of somebody archived too.
 */
export async function listLeaveForAdmin(
  filters: AdminLeaveFilters,
  options: {
    pageSize?: number;
    range?: { from: string; to: string };
    includeArchived?: boolean;
  } = {},
) {
  const pageSize = options.pageSize ?? ADMIN_PAGE_SIZE;
  const monthWhere = options.range
    ? {
        startDate: { lte: parseDateOnly(options.range.to) },
        endDate: { gte: parseDateOnly(options.range.from) },
      }
    : filters.month
      ? (() => {
          const start = parseDateOnly(`${filters.month}-01`);
          return { startDate: { lte: getMonthEnd(start) }, endDate: { gte: start } };
        })()
      : {};
  const scope = {
    deletedAt: null,
    member: options.includeArchived ? { currentProfile: "EMPLOYEE" as const } : liveEmployee,
    ...monthWhere,
    ...(filters.memberIds.length ? { memberId: { in: filters.memberIds } } : {}),
    ...(filters.types.length ? { type: { in: filters.types } } : {}),
  } satisfies Prisma.LeaveWhereInput;
  const where = {
    ...scope,
    ...(filters.hr === "pending" ? { hrProcessedAt: null } : {}),
    ...(filters.hr === "processed" ? { hrProcessedAt: { not: null } } : {}),
  } satisfies Prisma.LeaveWhereInput;

  const [totalItems, pendingCount, employees] = await Promise.all([
    prisma.leave.count({ where }),
    prisma.leave.count({ where: { ...scope, hrProcessedAt: null } }),
    prisma.member.findMany({
      where: liveEmployee,
      orderBy: [{ displayName: "asc" }, { email: "asc" }],
      select: { id: true, displayName: true, email: true, status: true },
    }),
  ]);
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const page = Math.min(filters.page, totalPages);
  const records = await prisma.leave.findMany({
    where,
    orderBy: [{ startDate: "desc" }, { member: { displayName: "asc" } }, { id: "desc" }],
    skip: (page - 1) * pageSize,
    take: pageSize,
    select: {
      ...leaveItemSelect,
      createdAt: true,
      hrProcessedAt: true,
      hrProcessedBy: { select: { displayName: true } },
    },
  });
  const [holidayDates, schedules] = await Promise.all([
    getHolidayDatesFor(records),
    schedulesFor(records),
  ]);
  const admin = { memberId: "", isAdmin: true };

  const rows: AdminLeaveRow[] = records.map((record) => ({
    ...(toLeaveItem(record, admin, holidayDates, schedules) as LeaveItem & {
      kind: "vacation" | "sick";
    }),
    memberEmail: record.member.email,
    createdAt: record.createdAt,
    hrProcessedAt: record.hrProcessedAt,
    hrProcessedByName: record.hrProcessedBy?.displayName ?? null,
  }));

  return {
    rows,
    page,
    totalPages,
    totalItems,
    pendingCount,
    employeeOptions: employees.map((employee) => ({
      id: employee.id,
      name: employee.displayName,
      email: employee.email,
      /** Only an active employee can have leave recorded; the filter still lists everyone. */
      active: employee.status === "ACTIVE",
    })),
  };
}

function toLeaveItem(
  record: LeaveItemRecord,
  viewer: LeaveViewer,
  holidayDates: string[],
  schedules: ReadonlyMap<string, readonly SchedulePeriod[]>,
): LeaveItem {
  const isOwn = record.memberId === viewer.memberId;
  const canSeeDetails = isOwn || viewer.isAdmin;
  const startDate = formatDateOnly(record.startDate);
  const endDate = formatDateOnly(record.endDate);
  const attachment =
    canSeeDetails && record.attachmentDocument && !record.attachmentDocument.deletedAt
      ? { filename: record.attachmentDocument.originalFilename }
      : null;

  return {
    id: record.id,
    memberId: record.memberId,
    memberName: record.member.displayName,
    kind: canSeeDetails ? (record.type === "SICK" ? "sick" : "vacation") : "absent",
    dayPart: record.dayPart,
    startDate,
    endDate,
    workdays: countLeaveWorkdays({
      startDate,
      endDate,
      dayPart: record.dayPart,
      holidayDates,
      schedule: schedules.get(record.memberId) ?? [],
    }).workdays,
    isOwn,
    note: canSeeDetails ? record.note : null,
    attachment,
  };
}

async function getHolidayDates(start: string, end: string) {
  return (await getPublicHolidaysInRange(start, end)).map(({ date }) => date);
}

function flattenHolidays(byYear: Map<number, { dates: string[] }>) {
  return [...byYear.values()].flatMap(({ dates }) => dates);
}

async function schedulesFor(records: ReadonlyArray<{ memberId: string }>) {
  return listSchedulePeriods([...new Set(records.map(({ memberId }) => memberId))]);
}

/**
 * The allowance facts a leave write leaves in its audit row: what an admin went over by, and
 * which years could not be checked. The dispatcher reads `allowanceUnchecked` to tell admins once
 * a year that the holiday calendar is missing.
 */
function allowanceAudit(allowance: { warnings: AllowanceWarning[]; overages: AllowanceOverage[] }) {
  return {
    ...(allowance.overages.length ? { overAllowanceBy: allowance.overages } : {}),
    ...(allowance.warnings.length
      ? {
          allowanceUnchecked: allowance.warnings.map((warning) => ({
            reason: warning.code === "ALLOWANCE_UNSET" ? "unset" : "holidays",
            year: warning.year,
          })),
        }
      : {}),
  };
}

async function getHolidayDatesFor(records: ReadonlyArray<{ startDate: Date; endDate: Date }>) {
  if (records.length === 0) return [];
  const start = records.reduce(
    (min, record) => (record.startDate < min ? record.startDate : min),
    records[0]!.startDate,
  );
  const end = records.reduce(
    (max, record) => (record.endDate > max ? record.endDate : max),
    records[0]!.endDate,
  );
  return getHolidayDates(formatDateOnly(start), formatDateOnly(end));
}

/** Serializes concurrent writes for one member, so two tabs cannot both pass the overlap check. */
async function lockMember(tx: Prisma.TransactionClient, memberId: string) {
  await tx.$queryRaw`SELECT id FROM members WHERE id = ${memberId}::uuid FOR UPDATE`;
}

/**
 * A full-day leave and logged time exclude each other (see `time-tracking/leave-guard.ts` for the
 * other direction). A half day leaves the rest of the day open, and a declared month is a monthly
 * figure dated to its 1st rather than work on that day, so neither counts. A running timer counts
 * as time on the day it started: once a leave covered that day the timer could never be stopped,
 * and nothing else can end it.
 */
async function assertNoTimeEntriesOnLeaveDays(
  tx: Prisma.TransactionClient,
  memberId: string,
  input: LeaveRange,
) {
  if (input.dayPart !== "FULL") return;

  const entry = await tx.timeEntry.findFirst({
    where: {
      memberId,
      deletedAt: null,
      source: { not: "DECLARED" },
      localDate: { gte: parseDateOnly(input.startDate), lte: parseDateOnly(input.endDate) },
    },
    select: { id: true },
  });

  const timer = entry
    ? null
    : await tx.runningTimer.findUnique({
        where: { memberId },
        select: { startedAt: true, timezone: true },
      });
  const timerDate = timer ? getTodayIsoInTimezone(timer.timezone, timer.startedAt) : null;
  const timerInRange =
    timerDate !== null && timerDate >= input.startDate && timerDate <= input.endDate;

  if (entry || timerInRange) {
    throw new LeaveError("Time is already logged on some of these days.", "TIME_ENTRIES_ON_DAYS");
  }
}

async function listLiveRanges(tx: Prisma.TransactionClient, memberId: string, excludeId?: string) {
  const leaves = await tx.leave.findMany({
    where: { memberId, deletedAt: null, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { startDate: true, endDate: true, dayPart: true },
  });

  return leaves.map((leave) => ({
    startDate: formatDateOnly(leave.startDate),
    endDate: formatDateOnly(leave.endDate),
    dayPart: leave.dayPart,
  }));
}

function auditSnapshot(input: LeaveFormInput) {
  return {
    type: input.type,
    startDate: input.startDate,
    endDate: input.endDate,
    dayPart: input.dayPart,
    note: input.note,
  };
}

async function putAttachment(
  file: LeaveAttachmentInput,
  contentType: string,
  context: { memberId: string; leaveId: string; storage?: ObjectStorage },
) {
  const storage = context.storage ?? getObjectStorage();
  const checksumSha256 = createHash("sha256").update(file.bytes).digest("hex");
  const ref = await storage.putObject({
    key: buildLeaveAttachmentKey({ ...context, originalFilename: file.originalFilename }),
    body: file.bytes,
    contentType,
    byteSize: file.byteSize,
    checksumSha256,
  });

  return { storage, ref, file, contentType, checksumSha256 };
}

function buildDocumentData(
  stored: Awaited<ReturnType<typeof putAttachment>>,
  ownerMemberId: string,
  uploadedByMemberId: string,
  now: Date,
) {
  return {
    type: "SICK_NOTE" as const,
    status: "AVAILABLE" as const,
    ownerMemberId,
    storageBucket: stored.ref.bucket,
    storageKey: stored.ref.key,
    originalFilename: stored.file.originalFilename,
    contentType: stored.contentType,
    byteSize: BigInt(stored.file.byteSize),
    checksumSha256: stored.checksumSha256,
    uploadedByMemberId,
    createdAt: now,
  };
}

export function buildLeaveAttachmentKey(input: {
  memberId: string;
  leaveId: string;
  originalFilename: string;
}) {
  const filename = input.originalFilename.trim().replaceAll(/[^a-zA-Z0-9._-]/g, "-") || "sick-note";
  return ["sick-notes", input.memberId, input.leaveId, `${randomUUID()}-${filename}`].join("/");
}
