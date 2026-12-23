"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { ORDER_FIELD_KEYS, type OrderFieldKey } from "@/src/lib/contracts";
import { isDateValue } from "@/src/lib/date-values";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import {
  ContractError,
  createNextVersion,
  createOrder,
  finishOrder,
  getDetailsForAssignment,
  getOrderForEditing,
  keepProjectTerms,
  listOrderStatusForAdmin,
  removeSignedCopy,
  saveDetailsForAssignment,
  saveOrderDraft,
  uploadSignedOrder,
  withdrawOrder,
  type ActorContext,
  type OrderDetailsForm,
  type OrderEdit,
  type OrderForEditing,
  type OrderStatusRow,
  type OrderTarget,
} from "@/src/server/contracts";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";

import type { ContractActionError, ContractActionResult } from "./actions.types";

const idSchema = z.uuid();
const targetSchema = z.object({
  assignmentId: idSchema,
  effectiveFrom: z.string().refine(isDateValue),
});
const fieldsSchema = z.partialRecord(z.enum(ORDER_FIELD_KEYS), z.string().max(10_000));
const editSchema = z.object({
  documentId: idSchema,
  revision: z.number().int().nonnegative(),
  // The text is checked against the document model in the domain, where its rules are.
  content: z.object({ hu: z.unknown(), en: z.unknown() }),
  issuedOn: z.string(),
  checkLanguage: z.enum(["hu", "en"]).nullable(),
});

export async function getOrderDetailsAction(
  assignmentId: string,
): Promise<ContractActionResult<OrderDetailsForm>> {
  return run(() => getDetailsForAssignment(idSchema.parse(assignmentId)));
}

export async function saveOrderDetailsAction(
  assignmentId: string,
  fields: Partial<Record<OrderFieldKey, string>>,
): Promise<ContractActionResult> {
  return run(
    async ({ actor }) => {
      await saveDetailsForAssignment(
        { assignmentId: idSchema.parse(assignmentId), fields: fieldsSchema.parse(fields) },
        actor,
      );
      return null;
    },
    { success: "detailsSaved" },
  );
}

/** The orders a pay change has left without a document, for the question right after it. */
export async function getOrdersToMakeAction(
  memberId: string,
  from: string,
): Promise<ContractActionResult<OrderStatusRow[]>> {
  return run(async ({ today }) => {
    const rows = await listOrderStatusForAdmin(today, { memberId: idSchema.parse(memberId) });
    return rows.filter(
      (row) => row.effectiveFrom >= from && (row.state === "missing" || row.amountDiffers),
    );
  });
}

export async function createOrderAction(
  target: OrderTarget,
): Promise<ContractActionResult<{ id: string }>> {
  return run(({ actor, today }) => createOrder({ ...targetSchema.parse(target), today }, actor), {
    refresh: true,
  });
}

export async function createNextVersionAction(
  documentId: string,
): Promise<ContractActionResult<{ id: string }>> {
  return run(
    ({ actor, today }) =>
      createNextVersion({ documentId: idSchema.parse(documentId), today }, actor),
    { refresh: true },
  );
}

export async function getOrderAction(
  documentId: string,
): Promise<ContractActionResult<OrderForEditing>> {
  return run(() => getOrderForEditing(idSchema.parse(documentId)));
}

export async function saveOrderAction(
  edit: OrderEdit,
): Promise<ContractActionResult<{ revision: number }>> {
  return run(() => saveOrderDraft(editSchema.parse(edit)));
}

export async function finishOrderAction(
  documentId: string,
  revision: number,
): Promise<ContractActionResult> {
  return run(
    async ({ actor }) => {
      await finishOrder(
        { documentId: idSchema.parse(documentId), revision: z.number().int().parse(revision) },
        actor,
      );
      return null;
    },
    { success: "finished", refresh: true },
  );
}

export async function withdrawOrderAction(
  documentId: string,
): Promise<ContractActionResult<{ removed: boolean }>> {
  return run(({ actor }) => withdrawOrder(idSchema.parse(documentId), actor), {
    success: "withdrawn",
    refresh: true,
  });
}

export async function keepProjectTermsAction(documentId: string): Promise<ContractActionResult> {
  return run(
    async ({ actor }) => {
      await keepProjectTerms(idSchema.parse(documentId), actor);
      return null;
    },
    { success: "termsKept" },
  );
}

/** `documentId` for an order made here, `assignmentId` and `effectiveFrom` for one made elsewhere. */
export async function uploadSignedOrderAction(
  formData: FormData,
): Promise<ContractActionResult<{ id: string }>> {
  return run(
    async ({ actor, today }) => {
      const documentId = formData.get("documentId");
      const file = formData.get("file");
      if (!(file instanceof File) || file.size === 0) throw new ContractError("file_type");

      return uploadSignedOrder(
        {
          target: documentId
            ? { documentId: idSchema.parse(documentId) }
            : targetSchema.parse({
                assignmentId: formData.get("assignmentId"),
                effectiveFrom: formData.get("effectiveFrom"),
              }),
          file: { bytes: Buffer.from(await file.arrayBuffer()) },
          amountConfirmed: formData.get("amountConfirmed") === "on",
          today,
        },
        actor,
      );
    },
    { success: "signedUploaded", refresh: true },
  );
}

export async function removeSignedCopyAction(documentId: string): Promise<ContractActionResult> {
  return run(
    async ({ actor }) => {
      await removeSignedCopy(idSchema.parse(documentId), actor);
      return null;
    },
    { success: "signedRemoved", refresh: true },
  );
}

async function run<T>(
  work: (context: { actor: ActorContext; today: string }) => Promise<T>,
  options: {
    success?:
      "detailsSaved" | "finished" | "withdrawn" | "termsKept" | "signedUploaded" | "signedRemoved";
    /** Set by what changes the list of orders. */
    refresh?: boolean;
  } = {},
): Promise<ContractActionResult<T>> {
  const t = await getTranslations("Contracts");

  try {
    const { member } = await requireAdminAppMemberForAction();
    const requestHeaders = await headers();
    const data = await work({
      actor: {
        actorMemberId: member.id,
        requestMetadata: {
          ipAddress: requestHeaders.get("x-forwarded-for"),
          userAgent: requestHeaders.get("user-agent"),
        },
      },
      today: getTodayIsoInTimezone(member.timezone),
    });
    if (options.refresh) revalidatePath("/admin/rates");
    return {
      status: "success",
      data,
      ...(options.success ? { message: t(`success.${options.success}`) } : {}),
    };
  } catch (error) {
    return toErrorState(error, t);
  }
}

function toErrorState(
  error: unknown,
  t: Awaited<ReturnType<typeof getTranslations<"Contracts">>>,
): ContractActionError {
  if (error instanceof AuthenticationError || error instanceof AuthorizationError) {
    return { status: "error", message: t("errors.not_allowed") };
  }
  if (error instanceof ContractError) {
    return {
      status: "error",
      message: t(`errors.${error.code}`),
      ...(error.code === "conflict" ? { code: "conflict" as const } : {}),
    };
  }
  if (error instanceof z.ZodError) return { status: "error", message: t("errors.invalid_field") };

  // The name only: a database error can quote the row, and the row has tax numbers and amounts.
  console.error("[contracts] action failed", error instanceof Error ? error.name : "unknown");
  return { status: "error", message: t("errors.failed") };
}
