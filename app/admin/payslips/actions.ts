"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { isDateValue } from "@/src/lib/date-values";
import { NEW_EMPLOYEE_EMAIL, type PayslipBatchDecision } from "@/src/lib/payslip-batch";
import { WORK_SCHEDULE_PRESETS } from "@/src/lib/work-schedules";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import {
  cutPayslipBatchPages,
  deletePayslip,
  importPayslipBatch,
  PAYSLIP_MAX_BYTES,
  PayslipBatchError,
  PayslipError,
  reviewPayslipBatch,
  uploadPayslip,
  type PayslipFileInput,
} from "@/src/server/payslips";
import { ObjectStorageConfigurationError } from "@/src/server/storage";
import { parseDateOnly } from "@/src/server/time-tracking";
import type {
  AdminPayslipActionState,
  ImportPayslipBatchState,
  PayslipBatchPagesState,
  ReviewPayslipBatchState,
} from "./action-state";

const uploadPayslipSchema = z.object({
  employeeMemberId: z.string().uuid(),
  periodStart: z.string().regex(/^\d{4}-\d{2}-01$/),
});

export async function uploadPayslipAction(
  _previousState: AdminPayslipActionState,
  formData: FormData,
): Promise<AdminPayslipActionState> {
  const t = await getTranslations("Payslips");
  const parsed = uploadPayslipSchema.safeParse({
    employeeMemberId: formData.get("employeeMemberId"),
    periodStart: formData.get("periodStart"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues.some((issue) => issue.path[0] === "employeeMemberId")
        ? t("errors.employeeRequired")
        : t("errors.monthRequired"),
    };
  }

  const file = formData.get("payslipFile");

  if (!(file instanceof File) || file.size <= 0) {
    return { status: "error", message: t("errors.fileRequired") };
  }

  if (file.size > PAYSLIP_MAX_BYTES) {
    return { status: "error", message: t("errors.fileTooLarge") };
  }

  try {
    const { member } = await requireAdminAppMemberForAction();
    const result = await uploadPayslip({
      employeeMemberId: parsed.data.employeeMemberId,
      actorMemberId: member.id,
      periodStart: parseDateOnly(parsed.data.periodStart, "Choose a valid month."),
      file: await toPayslipFile(file),
      requestMetadata: await getRequestMetadata(),
    });

    revalidatePath("/admin/payslips");
    revalidatePath("/payslips");
    revalidatePath("/admin/leave");
    revalidatePath("/leave");

    return {
      status: "success",
      message: result.replaced ? t("admin.upload.replaced") : t("admin.upload.success"),
      replaced: result.replaced,
      leaveReconciliation: result.leaveReconciliation,
    };
  } catch (error) {
    console.error("[payslips] upload failed", error);
    return {
      status: "error",
      message: getPayslipErrorMessage(error, t, "upload"),
    };
  }
}

export async function deletePayslipAction(input: {
  payslipId: string;
}): Promise<AdminPayslipActionState> {
  const t = await getTranslations("Payslips");

  if (!z.string().uuid().safeParse(input.payslipId).success) {
    return { status: "error", message: t("errors.deleteFailed") };
  }

  try {
    const { member } = await requireAdminAppMemberForAction();
    await deletePayslip({
      payslipId: input.payslipId,
      actorMemberId: member.id,
      isAdmin: true,
      requestMetadata: await getRequestMetadata(),
    });

    revalidatePath("/admin/payslips");
    revalidatePath("/payslips");
    return { status: "success", message: t("admin.delete.success") };
  } catch (error) {
    console.error("[payslips] delete failed", error);
    return {
      status: "error",
      message: getPayslipErrorMessage(error, t, "delete"),
    };
  }
}

const pagesSchema = z.array(z.number().int().min(1)).min(1);

const decisionsSchema: z.ZodType<PayslipBatchDecision[]> = z
  .array(
    z.intersection(
      z.object({
        pages: pagesSchema,
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        replace: z.boolean(),
      }),
      z.union([
        z.object({ memberId: z.string().uuid() }),
        z.object({
          newEmployee: z.object({
            firstName: z.string().trim().min(1),
            lastName: z.string().trim().min(1),
            email: z.string().trim().regex(NEW_EMPLOYEE_EMAIL),
            startDate: z.string().refine(isDateValue),
            preset: z.enum(WORK_SCHEDULE_PRESETS),
          }),
        }),
      ]),
    ),
  )
  .min(1);

/** Reads the accountant's PDF and says whose each page is. Saves nothing. */
export async function reviewPayslipBatchAction(
  formData: FormData,
): Promise<ReviewPayslipBatchState> {
  return runBatchAction(formData, async (file) => ({
    status: "success",
    review: await reviewPayslipBatch(file),
  }));
}

/** One person's pages out of the PDF, to look at before anything is saved. */
export async function readPayslipBatchPagesAction(
  formData: FormData,
): Promise<PayslipBatchPagesState> {
  return runBatchAction(formData, async (file) => ({
    status: "success",
    pdf: await cutPayslipBatchPages(file, pagesSchema.parse(readJson(formData, "pages"))),
  }));
}

export async function importPayslipBatchAction(
  formData: FormData,
): Promise<ImportPayslipBatchState> {
  return runBatchAction(formData, async (file, actorMemberId) => {
    const results = await importPayslipBatch({
      file,
      decisions: decisionsSchema.parse(readJson(formData, "decisions")),
      actorMemberId,
      requestMetadata: await getRequestMetadata(),
    });
    for (const path of [
      "/admin/payslips",
      "/payslips",
      "/admin/leave",
      "/leave",
      "/admin/people",
    ]) {
      revalidatePath(path);
    }
    return { status: "success", results };
  });
}

async function runBatchAction<T>(
  formData: FormData,
  work: (file: PayslipFileInput, actorMemberId: string) => Promise<T>,
): Promise<T | { status: "error"; message: string }> {
  const t = await getTranslations("Payslips");
  try {
    const { member } = await requireAdminAppMemberForAction();
    const file = formData.get("payslipFile");
    if (!(file instanceof File) || file.size <= 0) {
      return { status: "error", message: t("errors.fileRequired") };
    }
    if (file.size > PAYSLIP_MAX_BYTES) {
      return { status: "error", message: t("errors.fileTooLarge") };
    }
    return await work(await toPayslipFile(file), member.id);
  } catch (error) {
    if (error instanceof PayslipBatchError && error.code !== "invalid_pages") {
      return { status: "error", message: t(`batch.errors.${error.code}`) };
    }
    console.error("[payslips] batch failed", error);
    return { status: "error", message: getPayslipErrorMessage(error, t, "batch") };
  }
}

function readJson(formData: FormData, name: string): unknown {
  const value = formData.get(name);
  return typeof value === "string" ? JSON.parse(value) : null;
}

async function toPayslipFile(file: File): Promise<PayslipFileInput> {
  return {
    bytes: Buffer.from(await file.arrayBuffer()),
    originalFilename: file.name || "payslip.pdf",
    contentType:
      file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")
        ? "application/pdf"
        : file.type,
    byteSize: file.size,
  };
}

async function getRequestMetadata() {
  const requestHeaders = await headers();

  return {
    ipAddress: requestHeaders.get("x-forwarded-for"),
    userAgent: requestHeaders.get("user-agent"),
  };
}

function getPayslipErrorMessage(
  error: unknown,
  t: Awaited<ReturnType<typeof getTranslations>>,
  operation: "upload" | "delete" | "batch",
) {
  if (error instanceof AuthenticationError || error instanceof AuthorizationError) {
    return t("errors.notAllowed");
  }

  if (error instanceof ObjectStorageConfigurationError) {
    return t("errors.storageMissing");
  }

  if (error instanceof PayslipError) {
    if (error.message === "Employee profile required.") return t("errors.employeeRequired");
    if (error.message === "Payslip PDF is required.") return t("errors.fileRequired");
    if (error.message === "Payslip PDF is too large.") return t("errors.fileTooLarge");
    if (error.message === "Payslip must be a PDF.") return t("errors.pdfRequired");
  }

  return t(`errors.${operation}Failed`);
}
