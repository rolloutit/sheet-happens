"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import type { LeaveActionState } from "@/app/leave/action-state";
import {
  allowanceWarningMessages,
  getLeaveRequestMetadata,
  leaveErrorState,
  leaveFormFieldErrors,
  readLeaveFile,
  readConfirmedOverage,
  readLeaveForm,
} from "@/app/leave/leave-action-helpers";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import { reconcileLeaveFromLatestPayslips } from "@/src/server/payslips";
import type { ReconcileLeaveActionState } from "./reconcile-state";
import {
  ALLOWANCE_MAX_HALF_DAYS,
  ALLOWANCE_NOTE_MAX_LENGTH,
  AllowanceError,
  createLeaveForAdmin,
  deleteLeaveForAdmin,
  dismissHrCancellations,
  LeaveError,
  removeLeaveAttachmentForAdmin,
  setLeaveAllowance,
  setLeaveHrProcessed,
  updateLeaveForAdmin,
} from "@/src/server/leave";

const leaveIdSchema = z.string().uuid();

function revalidateLeave() {
  revalidatePath("/admin/leave");
  revalidatePath("/leave");
}

export async function createLeaveAction(
  _previousState: LeaveActionState,
  formData: FormData,
): Promise<LeaveActionState> {
  const t = await getTranslations("Leave");
  const memberId = leaveIdSchema.safeParse(formData.get("memberId"));
  const parsed = readLeaveForm(formData);

  if (!memberId.success || !parsed.success) {
    return {
      status: "error",
      message: t("errors.checkFields"),
      fieldErrors: {
        ...(parsed.success ? {} : leaveFormFieldErrors(parsed.error.issues, t)),
        ...(memberId.success ? {} : { memberId: t("errors.memberRequired") }),
      },
    };
  }

  try {
    const { member } = await requireAdminAppMemberForAction();
    const file = parsed.data.type === "SICK" ? await readLeaveFile(formData) : null;
    const result = await createLeaveForAdmin({
      ...parsed.data,
      memberId: memberId.data,
      actorMemberId: member.id,
      file,
      confirmedOverage: readConfirmedOverage(formData),
      requestMetadata: await getLeaveRequestMetadata(),
    });

    revalidateLeave();
    return {
      status: "success",
      message: t("form.created"),
      warnings: allowanceWarningMessages(result.warnings, t),
    };
  } catch (error) {
    // The shared message speaks to an employee recording their own leave; here it is the pick.
    if (error instanceof LeaveError && error.code === "EMPLOYEE_REQUIRED") {
      const message = t("errors.memberNotEmployee");
      return { status: "error", message, fieldErrors: { memberId: message } };
    }
    return leaveErrorState(error, t, "admin create");
  }
}

export async function updateLeaveAction(
  _previousState: LeaveActionState,
  formData: FormData,
): Promise<LeaveActionState> {
  const t = await getTranslations("Leave");
  const leaveId = leaveIdSchema.safeParse(formData.get("leaveId"));
  const parsed = readLeaveForm(formData);

  if (!leaveId.success) return { status: "error", message: t("errors.notFound") };
  if (!parsed.success) {
    return {
      status: "error",
      message: t("errors.checkFields"),
      fieldErrors: leaveFormFieldErrors(parsed.error.issues, t),
    };
  }

  try {
    const { member } = await requireAdminAppMemberForAction();
    const result = await updateLeaveForAdmin({
      ...parsed.data,
      leaveId: leaveId.data,
      actorMemberId: member.id,
      confirmedOverage: readConfirmedOverage(formData),
      requestMetadata: await getLeaveRequestMetadata(),
    });

    revalidateLeave();
    return {
      status: "success",
      message: t("form.updated"),
      warnings: allowanceWarningMessages(result.warnings, t),
    };
  } catch (error) {
    return leaveErrorState(error, t, "update");
  }
}

export async function deleteLeaveAction(input: { leaveId: string }): Promise<LeaveActionState> {
  const t = await getTranslations("Leave");
  const leaveId = leaveIdSchema.safeParse(input.leaveId);
  if (!leaveId.success) return { status: "error", message: t("errors.notFound") };

  try {
    const { member } = await requireAdminAppMemberForAction();
    await deleteLeaveForAdmin({
      leaveId: leaveId.data,
      actorMemberId: member.id,
      requestMetadata: await getLeaveRequestMetadata(),
    });

    revalidateLeave();
    return { status: "success", message: t("admin.deleted") };
  } catch (error) {
    return leaveErrorState(error, t, "delete");
  }
}

const hrProcessedSchema = z.object({
  leaveIds: z.array(leaveIdSchema).min(1).max(200),
  processed: z.boolean(),
});

export async function setLeaveHrProcessedAction(input: {
  leaveIds: string[];
  processed: boolean;
}): Promise<LeaveActionState> {
  const t = await getTranslations("Leave");
  const parsed = hrProcessedSchema.safeParse(input);
  if (!parsed.success) return { status: "error", message: t("errors.notFound") };

  try {
    const { member } = await requireAdminAppMemberForAction();
    const result = await setLeaveHrProcessed({
      ...parsed.data,
      actorMemberId: member.id,
      requestMetadata: await getLeaveRequestMetadata(),
    });

    revalidateLeave();
    return {
      status: "success",
      message: parsed.data.processed
        ? t("admin.hr.marked", { count: result.changed })
        : t("admin.hr.unmarked", { count: result.changed }),
    };
  } catch (error) {
    return leaveErrorState(error, t, "hr processed");
  }
}

export async function removeLeaveAttachmentAction(input: {
  leaveId: string;
}): Promise<LeaveActionState> {
  const t = await getTranslations("Leave");
  const leaveId = leaveIdSchema.safeParse(input.leaveId);
  if (!leaveId.success) return { status: "error", message: t("errors.notFound") };

  try {
    const { member } = await requireAdminAppMemberForAction();
    await removeLeaveAttachmentForAdmin({
      leaveId: leaveId.data,
      actorMemberId: member.id,
      requestMetadata: await getLeaveRequestMetadata(),
    });

    revalidateLeave();
    return { status: "success", message: t("attachment.removed") };
  } catch (error) {
    return leaveErrorState(error, t, "attachment removal");
  }
}

export async function dismissHrCancellationsAction(input: {
  leaveIds: string[];
}): Promise<LeaveActionState> {
  const t = await getTranslations("Leave");
  const parsed = z.array(leaveIdSchema).min(1).max(100).safeParse(input.leaveIds);
  if (!parsed.success) return { status: "error", message: t("errors.notFound") };

  try {
    const { member } = await requireAdminAppMemberForAction();
    const result = await dismissHrCancellations({
      leaveIds: parsed.data,
      actorMemberId: member.id,
      requestMetadata: await getLeaveRequestMetadata(),
    });

    revalidateLeave();
    return {
      status: "success",
      message: t("admin.cancelled.dismissed", { count: result.changed }),
    };
  } catch (error) {
    return leaveErrorState(error, t, "dismiss hr cancellation");
  }
}

const allowanceSchema = z.object({
  memberId: leaveIdSchema,
  year: z.coerce.number().int().min(2000).max(2100),
  // Days, in half-day steps; stored as half days.
  days: z.coerce
    .number()
    .min(0)
    .max(ALLOWANCE_MAX_HALF_DAYS / 2)
    .refine((value) => Number.isInteger(value * 2)),
  note: z
    .string()
    .trim()
    .max(ALLOWANCE_NOTE_MAX_LENGTH)
    .transform((value) => value || null),
});

export async function setLeaveAllowanceAction(
  _previousState: LeaveActionState,
  formData: FormData,
): Promise<LeaveActionState> {
  const t = await getTranslations("Leave");
  const parsed = allowanceSchema.safeParse({
    memberId: formData.get("memberId"),
    year: formData.get("year"),
    days: formData.get("days"),
    note: formData.get("note") ?? "",
  });
  if (!parsed.success) {
    const message = t("allowance.errors.invalid");
    return { status: "error", message, fieldErrors: { note: message } };
  }

  try {
    const { member } = await requireAdminAppMemberForAction();
    await setLeaveAllowance({
      memberId: parsed.data.memberId,
      year: parsed.data.year,
      halfDays: Math.round(parsed.data.days * 2),
      note: parsed.data.note,
      actorMemberId: member.id,
      requestMetadata: await getLeaveRequestMetadata(),
    });

    revalidateLeave();
    revalidatePath("/admin/people");
    return { status: "success", message: t("allowance.saved") };
  } catch (error) {
    if (error instanceof AllowanceError) {
      const message =
        error.code === "EMPLOYEE_REQUIRED"
          ? t("errors.memberNotEmployee")
          : t("allowance.errors.invalid");
      return { status: "error", message };
    }
    return leaveErrorState(error, t, "allowance");
  }
}

/**
 * Aligns every employee's allowance and used days to their latest uploaded payslip. Admin only;
 * safe to run again, a second run reports "matched" for everyone and writes nothing.
 */
export async function reconcileLeaveFromPayslipsAction(): Promise<ReconcileLeaveActionState> {
  const t = await getTranslations("Leave");

  try {
    const { member } = await requireAdminAppMemberForAction();
    const results = await reconcileLeaveFromLatestPayslips({
      actorMemberId: member.id,
      requestMetadata: await getLeaveRequestMetadata(),
    });

    revalidateLeave();
    return { status: "success", message: t("payslipReconcile.done"), results };
  } catch (error) {
    if (error instanceof AuthenticationError || error instanceof AuthorizationError) {
      return { status: "error", message: t("errors.notAllowed"), results: [] };
    }
    console.error("[leave] payslip reconciliation failed", error);
    return { status: "error", message: t("payslipReconcile.failed"), results: [] };
  }
}
