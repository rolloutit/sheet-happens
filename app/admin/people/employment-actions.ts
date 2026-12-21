"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import { z } from "zod";

import { getLeaveRequestMetadata } from "@/app/leave/leave-action-helpers";
import { formatDateRangeLabel } from "@/src/lib/formatting";
import { WORK_SCHEDULE_PRESETS } from "@/src/lib/work-schedules";
import {
  changeScheduleFrom,
  createSchedulePeriod,
  deleteSchedulePeriod,
  getSchedulePeriods,
  ScheduleError,
  updateSchedulePeriod,
  type SchedulePeriodRow,
} from "@/src/server/attendance/schedules";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import { listMemberAllowances } from "@/src/server/leave";

export type EmploymentActionState = { status: "success" | "error"; message: string };

export type MemberEmployment = {
  periods: SchedulePeriodRow[];
  allowances: Array<{ year: number; halfDays: number; note: string | null }>;
};

const idSchema = z.string().uuid();
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const presetSchema = z.enum(WORK_SCHEDULE_PRESETS);

/** The drawer loads this when it opens, so the people list does not pay for it on every row. */
export async function getMemberEmploymentAction(memberId: string): Promise<MemberEmployment> {
  await requireAdminAppMemberForAction();
  const id = idSchema.parse(memberId);
  const [periods, allowances] = await Promise.all([
    getSchedulePeriods(id),
    listMemberAllowances(id),
  ]);
  return { periods, allowances };
}

async function run(
  scope: string,
  work: (actorMemberId: string) => Promise<unknown>,
  successKey: string,
): Promise<EmploymentActionState> {
  const t = await getTranslations("WorkSchedule");
  try {
    const { member } = await requireAdminAppMemberForAction();
    await work(member.id);
    revalidatePath("/admin/people");
    revalidatePath("/admin/leave");
    revalidatePath("/leave");
    return { status: "success", message: t(successKey) };
  } catch (error) {
    if (error instanceof AuthenticationError || error instanceof AuthorizationError) {
      return { status: "error", message: t("errors.notAllowed") };
    }
    if (error instanceof ScheduleError) {
      if (error.code === "LEAVE_OUTSIDE") {
        const current = await getLocale();
        return {
          status: "error",
          message: t("errors.LEAVE_OUTSIDE", {
            leaves: error.leaves
              .map((leave) => formatDateRangeLabel(leave.startDate, leave.endDate, current))
              .join(", "),
          }),
        };
      }
      return { status: "error", message: t(`errors.${error.code}`) };
    }
    if (error instanceof z.ZodError) {
      return { status: "error", message: t("errors.INVALID_RANGE") };
    }
    console.error(`[schedules] ${scope} failed`, error);
    return { status: "error", message: t("errors.saveFailed") };
  }
}

export async function changeScheduleAction(input: {
  memberId: string;
  preset: string;
  from: string;
}) {
  return run(
    "change",
    async (actorMemberId) => {
      const parsed = z
        .object({ memberId: idSchema, preset: presetSchema, from: dateSchema })
        .parse(input);
      await changeScheduleFrom({
        ...parsed,
        actorMemberId,
        requestMetadata: await getLeaveRequestMetadata(),
      });
    },
    "changed",
  );
}

export async function createSchedulePeriodAction(input: {
  memberId: string;
  preset: string;
  validFrom: string;
  validTo: string | null;
}) {
  return run(
    "create",
    async (actorMemberId) => {
      const parsed = z
        .object({
          memberId: idSchema,
          preset: presetSchema,
          validFrom: dateSchema,
          validTo: dateSchema.nullable(),
        })
        .parse(input);
      await createSchedulePeriod({
        ...parsed,
        actorMemberId,
        requestMetadata: await getLeaveRequestMetadata(),
      });
    },
    "created",
  );
}

export async function updateSchedulePeriodAction(input: {
  periodId: string;
  preset: string;
  validFrom: string;
  validTo: string | null;
}) {
  return run(
    "update",
    async (actorMemberId) => {
      const parsed = z
        .object({
          periodId: idSchema,
          preset: presetSchema,
          validFrom: dateSchema,
          validTo: dateSchema.nullable(),
        })
        .parse(input);
      await updateSchedulePeriod({
        ...parsed,
        actorMemberId,
        requestMetadata: await getLeaveRequestMetadata(),
      });
    },
    "updated",
  );
}

export async function deleteSchedulePeriodAction(input: { periodId: string }) {
  return run(
    "delete",
    async (actorMemberId) => {
      const periodId = idSchema.parse(input.periodId);
      await deleteSchedulePeriod({
        periodId,
        actorMemberId,
        requestMetadata: await getLeaveRequestMetadata(),
      });
    },
    "deleted",
  );
}
