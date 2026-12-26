"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import {
  CONTRACT_FIELD_KEYS,
  TERMINATION_KINDS,
  type ContractKind,
  type TerminationInput,
} from "@/src/lib/contracts";
import { isDateValue } from "@/src/lib/date-values";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import {
  ContractError,
  createAmendment,
  createNextVersion,
  createOrder,
  createTermination,
  finishContract,
  getContractForEditing,
  getDetailsForAssignment,
  getDetailsForEmployee,
  keepProjectTerms,
  listAmendmentStatusForAdmin,
  listOrderStatusForAdmin,
  removeSignedCopy,
  saveContractDraft,
  saveDetailsForAssignment,
  saveDetailsForEmployee,
  saveDetailsForLeaver,
  terminationSchema,
  uploadSignedCopy,
  withdrawContract,
  type ActorContext,
  type ContractDetailsForm,
  type ContractDetailsInput,
  type ContractEdit,
  type ContractForEditing,
} from "@/src/server/contracts";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";

import type { ContractActionError, ContractActionResult } from "./actions.types";
import { amendmentRow, orderRow, type ContractOwner, type ContractRow } from "./contract-rows";

const idSchema = z.uuid();
const ownerSchema = z.object({
  memberId: idSchema,
  assignmentId: idSchema.nullable(),
  termination: z.enum(TERMINATION_KINDS).optional(),
});
const daySchema = z.string().refine(isDateValue);
const fieldsSchema = z.partialRecord(z.enum(CONTRACT_FIELD_KEYS), z.string().max(10_000));
const editSchema = z.object({
  documentId: idSchema,
  revision: z.number().int().nonnegative(),
  // The text is checked against the document model in the domain, where its rules are.
  content: z.object({ hu: z.unknown().optional(), en: z.unknown().optional() }),
  issuedOn: z.string(),
  checkLanguage: z.enum(["hu", "en"]).nullable(),
});
const terminationRequestSchema = z.object({
  memberId: idSchema,
  input: terminationSchema,
  fields: fieldsSchema,
  lawConfirmed: z.boolean(),
  replaces: z.object({ id: idSchema, revision: z.number().int().nonnegative() }).nullable(),
});

export async function getContractDetailsAction(
  owner: ContractOwner,
): Promise<ContractActionResult<ContractDetailsForm>> {
  return run(() => {
    const { memberId, assignmentId } = ownerSchema.parse(owner);
    return assignmentId ? getDetailsForAssignment(assignmentId) : getDetailsForEmployee(memberId);
  });
}

export async function saveContractDetailsAction(
  owner: ContractOwner,
  input: ContractDetailsInput,
): Promise<ContractActionResult> {
  return run(
    async ({ actor }) => {
      const { memberId, assignmentId, termination } = ownerSchema.parse(owner);
      const fields = fieldsSchema.parse(input);
      if (termination) await saveDetailsForLeaver({ memberId, fields }, actor);
      else if (assignmentId) await saveDetailsForAssignment({ assignmentId, fields }, actor);
      else await saveDetailsForEmployee({ memberId, fields }, actor);
      return null;
    },
    { success: "detailsSaved" },
  );
}

/** The documents a pay change has left missing, for the question right after it. */
export async function getContractsToMakeAction(
  kind: ContractKind,
  memberId: string,
  from: string,
): Promise<ContractActionResult<ContractRow[]>> {
  return run(async ({ today }) => {
    const only = { memberId: idSchema.parse(memberId) };
    const rows =
      kind === "order"
        ? (await listOrderStatusForAdmin(today, only)).map(orderRow)
        : (await listAmendmentStatusForAdmin(today, only)).map(amendmentRow);
    return rows.filter(
      (row) =>
        row.pay &&
        row.pay.effectiveFrom >= from &&
        (row.state === "missing" || row.amountDiffers || row.previousDiffers),
    );
  });
}

export async function createContractAction(
  owner: ContractOwner,
  day: string,
): Promise<ContractActionResult<{ id: string }>> {
  return run(
    ({ actor, today }) => {
      const { memberId, assignmentId } = ownerSchema.parse(owner);
      const effectiveFrom = daySchema.parse(day);
      return assignmentId
        ? createOrder({ assignmentId, effectiveFrom, today }, actor)
        : createAmendment({ memberId, effectiveFrom, today }, actor);
    },
    { refresh: true },
  );
}

/** The agreement or the notice that ends an employment, from what its form asked for. */
export async function createTerminationAction(request: {
  memberId: string;
  input: TerminationInput;
  fields: ContractDetailsInput;
  lawConfirmed: boolean;
  replaces: { id: string; revision: number } | null;
}): Promise<ContractActionResult<{ id: string }>> {
  return run(({ actor }) => createTermination(terminationRequestSchema.parse(request), actor), {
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

export async function getContractAction(
  documentId: string,
): Promise<ContractActionResult<ContractForEditing>> {
  return run(() => getContractForEditing(idSchema.parse(documentId)));
}

export async function saveContractAction(
  edit: ContractEdit,
): Promise<ContractActionResult<{ revision: number }>> {
  return run(() => saveContractDraft(editSchema.parse(edit)));
}

export async function finishContractAction(
  documentId: string,
  revision: number,
): Promise<ContractActionResult> {
  return run(
    async ({ actor }) => {
      await finishContract(
        { documentId: idSchema.parse(documentId), revision: z.number().int().parse(revision) },
        actor,
      );
      return null;
    },
    { success: "finished", refresh: true },
  );
}

export async function withdrawContractAction(
  documentId: string,
): Promise<ContractActionResult<{ removed: boolean }>> {
  return run(({ actor }) => withdrawContract(idSchema.parse(documentId), actor), {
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

/** `documentId` for a document made here; for one made elsewhere, whose it is and from when. */
export async function uploadSignedCopyAction(
  formData: FormData,
): Promise<ContractActionResult<{ id: string }>> {
  return run(
    async ({ actor, today }) => {
      const documentId = formData.get("documentId");
      const file = formData.get("file");
      if (!(file instanceof File) || file.size === 0) throw new ContractError("file_type");

      return uploadSignedCopy(
        {
          target: documentId
            ? { documentId: idSchema.parse(documentId) }
            : { ...uploadOwner(formData), effectiveFrom: daySchema.parse(formData.get("day")) },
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

function uploadOwner(formData: FormData) {
  const assignmentId = formData.get("assignmentId");
  return assignmentId
    ? { assignmentId: idSchema.parse(assignmentId) }
    : { memberId: idSchema.parse(formData.get("memberId")) };
}

async function run<T>(
  work: (context: { actor: ActorContext; today: string }) => Promise<T>,
  options: {
    success?:
      "detailsSaved" | "finished" | "withdrawn" | "termsKept" | "signedUploaded" | "signedRemoved";
    /** Set by what changes the lists of documents. */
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
    if (options.refresh) {
      revalidatePath("/admin/rates");
      revalidatePath("/admin/people/[memberId]/termination", "page");
    }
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

  // The name only: a database error can quote the row, and the row has identifiers and amounts.
  console.error("[contracts] action failed", error instanceof Error ? error.name : "unknown");
  return { status: "error", message: t("errors.failed") };
}
