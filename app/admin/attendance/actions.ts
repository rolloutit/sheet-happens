"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { acknowledgeAttendanceMonth, AttendanceError } from "@/src/server/attendance/attendance";
import {
  ATTENDANCE_BODY_MAX,
  ATTENDANCE_SUBJECT_MAX,
  AttendanceSendError,
  sendAttendanceToAccountant,
  type AttendanceSendBlocker,
} from "@/src/server/attendance/attendance-send";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";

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
  | { status: "sent" | "failed" | "duplicate"; exportId: string }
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
      status: result.duplicate ? "duplicate" : result.status === "SENT" ? "sent" : "failed",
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
