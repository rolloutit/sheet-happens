"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { acknowledgeAttendanceMonth, AttendanceError } from "@/src/server/attendance/attendance";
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
