"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import { z } from "zod";

import { formatDateLabel } from "@/src/lib/formatting";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";
import {
  archiveInactiveMember,
  InactiveMemberError,
  MemberLifecycleError,
  setInactivitySnooze,
} from "@/src/server/users";
import type { AdminPeopleActionState } from "../actions.types";

const memberIdSchema = z.uuid();

export async function archiveInactiveMemberAction(
  memberId: string,
): Promise<AdminPeopleActionState> {
  return runInactiveMemberAction(async (admin) => {
    const t = await getTranslations("AdminPeopleActions");
    const result = await archiveInactiveMember({
      memberId: memberIdSchema.parse(memberId),
      ...admin,
    });
    return t("success.memberArchived", {
      sessions: t("counts.sessions", { count: result.revokedSessionCount }),
      invitations: t("counts.invitations", { count: result.revokedInvitationCount }),
    });
  });
}

export async function setInactivitySnoozeAction(
  memberId: string,
  snooze: boolean,
): Promise<AdminPeopleActionState> {
  return runInactiveMemberAction(async (admin) => {
    const [t, locale] = await Promise.all([getTranslations("AdminPeopleActions"), getLocale()]);
    const result = await setInactivitySnooze({
      memberId: memberIdSchema.parse(memberId),
      snooze: snooze === true,
      ...admin,
    });
    return result.snoozedUntil
      ? t("inactive.snoozed", {
          name: result.name,
          date: formatDateLabel(result.snoozedUntil, locale),
        })
      : t("inactive.snoozeEnded", { name: result.name });
  });
}

async function runInactiveMemberAction(
  action: (admin: { actorMemberId: string; today: string }) => Promise<string>,
): Promise<AdminPeopleActionState> {
  const t = await getTranslations("AdminPeopleActions");

  try {
    const { member: admin } = await requireAdminAppMemberForAction();
    const message = await action({
      actorMemberId: admin.id,
      today: getTodayIsoInTimezone(admin.timezone),
    });
    revalidatePath("/admin/people");
    revalidatePath("/admin/people/inactive");
    return { status: "success", message };
  } catch (error) {
    if (error instanceof InactiveMemberError) {
      return { status: "error", message: t(`inactive.${error.code}`) };
    }
    if (
      error instanceof MemberLifecycleError ||
      error instanceof AuthenticationError ||
      error instanceof AuthorizationError
    ) {
      return { status: "error", message: error.message };
    }
    return { status: "error", message: t("errors.memberActionFailed") };
  }
}
