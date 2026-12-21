"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { ANNOUNCEMENT_KEYS, markAnnouncementSeen } from "@/src/server/announcements";
import {
  requireActiveAppMemberForAction,
  requireAdminAppMemberForAction,
} from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import {
  parseSickNoteMonth,
  SickNoteError,
  sendSickNotesToAccountant,
  type SickNoteSendBlocker,
} from "@/src/server/leave";
import {
  ManualReminderError,
  sendManualWeeklyReminder,
} from "@/src/server/notifications/manual-reminder";

export type ReminderActionState = { status: "idle" | "success" | "error"; message: string };

export async function sendFlaggedMemberReminderAction(
  _state: ReminderActionState,
  formData: FormData,
): Promise<ReminderActionState> {
  const t = await getTranslations("Dashboard.admin.flagged");

  try {
    const { member } = await requireAdminAppMemberForAction();
    const requestHeaders = await headers();
    await sendManualWeeklyReminder({
      actorMemberId: member.id,
      memberId: String(formData.get("memberId") ?? ""),
      weekStart: String(formData.get("weekStart") ?? ""),
      requestMetadata: {
        requestId: requestHeaders.get("x-request-id"),
        ipAddress:
          requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ??
          requestHeaders.get("x-real-ip"),
        userAgent: requestHeaders.get("user-agent"),
      },
    });
    revalidatePath("/dashboard");
    return { status: "success", message: t("reminderSent") };
  } catch (error) {
    if (error instanceof ManualReminderError) {
      return { status: "error", message: t(`reminderErrors.${error.code}`) };
    }
    if (error instanceof AuthenticationError || error instanceof AuthorizationError) {
      return { status: "error", message: t("reminderErrors.unauthorized") };
    }
    return { status: "error", message: t("reminderErrors.failed") };
  }
}

const sendSickNotesSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  idempotencyKey: z.string().uuid(),
  subject: z.string().max(1_000),
  body: z.string().max(20_000),
});

export type SendSickNotesResult =
  | { status: "sent" | "duplicate" | "failed" | "pending"; exportId: string }
  | { status: "stale" | "error" }
  | { status: "blocked"; blockers: SickNoteSendBlocker[] };

/** "Orvosi igazolások küldése a könyvelőnek": the month's notes, to the configured accountant. */
export async function sendSickNotesAction(input: unknown): Promise<SendSickNotesResult> {
  const { member, authUser } = await requireAdminAppMemberForAction();
  const parsed = sendSickNotesSchema.safeParse(input);
  const period = parsed.success ? parseSickNoteMonth(parsed.data.month) : null;
  if (!parsed.success || !period) return { status: "error" };

  const requestHeaders = await headers();
  try {
    const result = await sendSickNotesToAccountant({
      ...period,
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
    revalidatePath("/dashboard");
    // An earlier attempt is reported as what it was: only a sent one is "already sent".
    const status =
      result.status === "FAILED"
        ? "failed"
        : result.status === "PENDING"
          ? "pending"
          : result.duplicate
            ? "duplicate"
            : "sent";
    return { status, exportId: result.exportId };
  } catch (error) {
    if (error instanceof SickNoteError) {
      if (error.code === "BLOCKED") return { status: "blocked", blockers: error.blockers };
      return { status: error.code === "STALE" ? "stale" : "error" };
    }
    throw error;
  }
}

const announcementSchema = z.enum(ANNOUNCEMENT_KEYS);

/**
 * Marks a one-off announcement as seen by the signed-in member, so it plays once. Silent by
 * design: a failure only means the present is offered again next time, which is no harm.
 */
export async function markAnnouncementSeenAction(key: unknown): Promise<{ ok: boolean }> {
  const parsed = announcementSchema.safeParse(key);
  if (!parsed.success) return { ok: false };

  try {
    const { member } = await requireActiveAppMemberForAction();
    const requestHeaders = await headers();
    await markAnnouncementSeen({
      key: parsed.data,
      member,
      requestMetadata: {
        ipAddress:
          requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ??
          requestHeaders.get("x-real-ip"),
        userAgent: requestHeaders.get("user-agent"),
      },
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
