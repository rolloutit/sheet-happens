"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { acknowledgeAttendanceMonth, AttendanceError } from "@/src/server/attendance/attendance";
import {
  AttendanceOverrideError,
  clearAttendanceDayOverride,
  setAttendanceDayOverride,
  type AttendanceOverrideErrorCode,
} from "@/src/server/attendance/attendance-overrides";
import {
  ATTENDANCE_BODY_MAX,
  ATTENDANCE_SUBJECT_MAX,
  AttendanceSendError,
  sendAttendanceToAccountant,
  type AttendanceSendBlocker,
} from "@/src/server/attendance/attendance-send";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import {
  addTransferredWorkday,
  removeTransferredWorkday,
  TransferredWorkdayError,
  type TransferredWorkdayErrorCode,
} from "@/src/server/leave/transferred-workdays";

export type AcknowledgeAttendanceResult = {
  status: "success" | "stale" | "holidaysUnavailable" | "error";
};

const acknowledgeSchema = z.object({
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
});

/** "Láttam": moves a month's acknowledged record to what the admin was shown. */
export async function acknowledgeAttendanceMonthAction(
  input: unknown,
): Promise<AcknowledgeAttendanceResult> {
  const { member } = await requireAdminAppMemberForAction();
  const parsed = acknowledgeSchema.safeParse(input);
  if (!parsed.success) return { status: "error" };

  const requestHeaders = await headers();
  try {
    await acknowledgeAttendanceMonth({
      year: parsed.data.year,
      month: parsed.data.month,
      expectedHash: parsed.data.hash,
      actorMemberId: member.id,
      requestMetadata: {
        ipAddress: requestHeaders.get("x-forwarded-for"),
        userAgent: requestHeaders.get("user-agent"),
      },
    });
  } catch (error) {
    if (error instanceof AttendanceError) {
      if (error.code === "STALE") return { status: "stale" };
      if (error.code === "HOLIDAYS_UNAVAILABLE") return { status: "holidaysUnavailable" };
      return { status: "error" };
    }
    throw error;
  }

  revalidatePath("/admin/attendance");
  return { status: "success" };
}

export type SendAttendanceResult =
  | { status: "sent" | "failed" | "duplicate" | "pending"; exportId: string }
  | { status: "stale" | "error" }
  | { status: "blocked"; blockers: AttendanceSendBlocker[] };

const sendSchema = z.object({
  year: z.number().int(),
  months: z.array(z.number().int().min(1).max(12)).min(1).max(12),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  idempotencyKey: z.uuid(),
  subject: z
    .string()
    .min(1)
    .max(ATTENDANCE_SUBJECT_MAX * 2),
  body: z
    .string()
    .min(1)
    .max(ATTENDANCE_BODY_MAX * 2),
});

/**
 * "Küldés a könyvelőnek". The recipients are not part of the input: the domain reads them from the
 * payroll settings, so this action cannot be used to mail the record anywhere else.
 */
export async function sendAttendanceToAccountantAction(
  input: unknown,
): Promise<SendAttendanceResult> {
  const { member, authUser } = await requireAdminAppMemberForAction();
  const parsed = sendSchema.safeParse(input);
  if (!parsed.success) return { status: "error" };

  const requestHeaders = await headers();
  try {
    const result = await sendAttendanceToAccountant({
      year: parsed.data.year,
      months: parsed.data.months,
      expectedHash: parsed.data.hash,
      idempotencyKey: parsed.data.idempotencyKey,
      subject: parsed.data.subject,
      body: parsed.data.body,
      actor: { memberId: member.id, email: authUser.email },
      requestMetadata: {
        ipAddress: requestHeaders.get("x-forwarded-for"),
        userAgent: requestHeaders.get("user-agent"),
      },
    });
    revalidatePath("/admin/attendance");
    return {
      status: sendResultStatus(result),
      exportId: result.exportId,
    };
  } catch (error) {
    if (error instanceof AttendanceSendError) {
      if (error.code === "BLOCKED") return { status: "blocked", blockers: error.blockers };
      return { status: error.code === "STALE" ? "stale" : "error" };
    }
    if (error instanceof AttendanceError) return { status: "error" };
    throw error;
  }
}

/**
 * An earlier attempt with the same key is reported as what it was: only a sent one is "already
 * sent"; a failed one can be retried with a new key; an unfinished one must be checked first.
 */
function sendResultStatus(result: { status: "PENDING" | "SENT" | "FAILED"; duplicate: boolean }) {
  if (result.status === "FAILED") return "failed" as const;
  if (result.status === "PENDING") return "pending" as const;
  return result.duplicate ? ("duplicate" as const) : ("sent" as const);
}

export type AttendanceDayResult =
  | { status: "success" }
  | { status: "invalidTime" | "notEmployed" | "onLeave" | "leaveHalf" | "notFound" | "error" };

const dayOverrideErrors: Record<AttendanceOverrideErrorCode, AttendanceDayResult["status"]> = {
  INVALID_DATE: "error",
  INVALID_TIME: "invalidTime",
  NOT_EMPLOYED: "notEmployed",
  ON_LEAVE: "onLeave",
  LEAVE_HALF: "leaveHalf",
  NOT_FOUND: "notFound",
};

const dayKeySchema = z.object({
  memberId: z.uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const setDaySchema = dayKeySchema.extend({
  start: z.number().int().min(0).max(1440),
  end: z.number().int().min(0).max(1440),
});

async function runDayOverride(
  run: (metadata: { ipAddress: string | null; userAgent: string | null }) => Promise<unknown>,
) {
  const requestHeaders = await headers();
  try {
    await run({
      ipAddress: requestHeaders.get("x-forwarded-for"),
      userAgent: requestHeaders.get("user-agent"),
    });
  } catch (error) {
    if (error instanceof AttendanceOverrideError) return { status: dayOverrideErrors[error.code] };
    throw error;
  }
  revalidatePath("/admin/attendance");
  return { status: "success" } as const;
}

/** Corrects the hours an employee worked on one day of the attendance record. */
export async function setAttendanceDayAction(input: unknown): Promise<AttendanceDayResult> {
  const { member } = await requireAdminAppMemberForAction();
  const parsed = setDaySchema.safeParse(input);
  if (!parsed.success) return { status: "error" };

  return runDayOverride((requestMetadata) =>
    setAttendanceDayOverride({ ...parsed.data, actorMemberId: member.id, requestMetadata }),
  );
}

/** Returns a corrected day to the hours of the schedule. */
export async function clearAttendanceDayAction(input: unknown): Promise<AttendanceDayResult> {
  const { member } = await requireAdminAppMemberForAction();
  const parsed = dayKeySchema.safeParse(input);
  if (!parsed.success) return { status: "error" };

  return runDayOverride((requestMetadata) =>
    clearAttendanceDayOverride({ ...parsed.data, actorMemberId: member.id, requestMetadata }),
  );
}

export type TransferredWorkdayResult =
  { status: "success" } | { status: "error"; code: TransferredWorkdayErrorCode | "UNKNOWN" };

const dateValueSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The leave pages and `/time` count with the same list, so all of them are refreshed. */
async function runTransferredWorkday(
  run: (metadata: { ipAddress: string | null; userAgent: string | null }) => Promise<void>,
): Promise<TransferredWorkdayResult> {
  const requestHeaders = await headers();
  try {
    await run({
      ipAddress: requestHeaders.get("x-forwarded-for"),
      userAgent: requestHeaders.get("user-agent"),
    });
  } catch (error) {
    if (error instanceof TransferredWorkdayError) return { status: "error", code: error.code };
    throw error;
  }
  for (const path of ["/admin/attendance", "/admin/leave", "/leave", "/time"]) revalidatePath(path);
  return { status: "success" };
}

/** Lists a Saturday as worked in exchange for a weekday off. */
export async function addTransferredWorkdayAction(
  input: unknown,
): Promise<TransferredWorkdayResult> {
  const { member } = await requireAdminAppMemberForAction();
  const parsed = z
    .object({ workedDate: dateValueSchema, restDate: dateValueSchema })
    .safeParse(input);
  if (!parsed.success) return { status: "error", code: "INVALID_DATE" };

  return runTransferredWorkday((requestMetadata) =>
    addTransferredWorkday({ ...parsed.data, actorMemberId: member.id, requestMetadata }),
  );
}

export async function removeTransferredWorkdayAction(
  input: unknown,
): Promise<TransferredWorkdayResult> {
  const { member } = await requireAdminAppMemberForAction();
  const parsed = z.object({ workedDate: dateValueSchema }).safeParse(input);
  if (!parsed.success) return { status: "error", code: "INVALID_DATE" };

  return runTransferredWorkday((requestMetadata) =>
    removeTransferredWorkday({ ...parsed.data, actorMemberId: member.id, requestMetadata }),
  );
}
