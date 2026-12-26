"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import {
  QUICK_INVOICES_PATH,
  QUICK_PAIRING_PATH,
  QUICK_PAYSLIPS_PATH,
  QUICK_PREVIEW_PATH,
} from "@/src/lib/quick-routes";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import {
  approvePayslip,
  correctInvoiceNumber,
  decideQuickSuspect,
  getPayslipSplit,
  QuickError,
  requestInvoiceSend,
  saveQuickPairing,
  suggestInvoiceNumbers,
  syncQuickCostTypes,
  type InvoiceNumberCorrection,
  type QuickActor,
  type QuickPairingChanges,
} from "@/src/server/quick";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";

import type {
  QuickActionState,
  QuickNumberCorrectionState,
  QuickNumberSuggestionsState,
  QuickPayslipInput,
  QuickPayslipSplitState,
  QuickSuspectInput,
} from "./actions.types";

const costTypeSchema = z
  .union([z.strictObject({ id: z.uuid() }), z.strictObject({ name: z.string().max(200) })])
  .nullable();
const changesSchema = z.strictObject({
  projects: z
    .array(z.strictObject({ projectId: z.uuid(), costType: costTypeSchema }))
    .max(1000)
    .optional(),
  members: z
    .array(
      z.strictObject({
        memberId: z.uuid(),
        partnerId: z.number().int().positive().nullable().optional(),
        suggestedOver: z.number().int().positive().nullable().optional(),
        restCostType: costTypeSchema.optional(),
      }),
    )
    .max(1000)
    .optional(),
  settings: z
    .strictObject({
      salaryCostType: costTypeSchema.optional(),
      internalCostType: costTypeSchema.optional(),
    })
    .optional(),
});

const decisionSchema = z.strictObject({
  invoiceId: z.uuid(),
  expenseId: z.number().int().positive(),
  isSame: z.boolean(),
});
const correctionSchema = z.strictObject({
  invoiceId: z.uuid(),
  from: z.string().max(200),
  to: z.string().max(200),
  isShared: z.boolean(),
});
const payslipSchema = z.strictObject({
  payslipId: z.uuid(),
  grossAmount: z.string().max(20),
});
const approvalSchema = payslipSchema.extend({ fingerprint: z.string().length(64) });

/** Reads the list of cost types from QUiCK again. */
export async function fetchQuickCostTypesAction(): Promise<QuickActionState> {
  return write("fetched", (actor) => syncQuickCostTypes(actor));
}

/** Saves in this app only: nothing is created or changed in QUiCK. */
export async function saveQuickPairingAction(
  changes: QuickPairingChanges,
): Promise<QuickActionState> {
  return write("saved", (actor) => saveQuickPairing(changesSchema.parse(changes), actor));
}

/** Puts one accepted invoice in the queue. The next tick of the dispatcher writes it to QUiCK. */
export async function sendQuickInvoiceAction(invoiceId: string): Promise<QuickActionState> {
  return write("queued", (actor) => requestInvoiceSend(z.uuid().parse(invoiceId), actor));
}

/** Says whether an item in QUiCK is this invoice. The next tick of the dispatcher goes on with it. */
export async function decideQuickSuspectAction(
  input: QuickSuspectInput,
): Promise<QuickActionState> {
  return write(input?.isSame ? "itemConfirmed" : "itemRuledOut", (actor) =>
    decideQuickSuspect(decisionSchema.parse(input), actor),
  );
}

/** What the number of an accepted invoice may be, from QUiCK and from its PDF. Only reads. */
export async function suggestQuickInvoiceNumbersAction(
  invoiceId: string,
): Promise<QuickNumberSuggestionsState> {
  const result = await run(() => suggestInvoiceNumbers(z.uuid().parse(invoiceId)));
  return "error" in result
    ? { status: "error", message: result.error }
    : { status: "success", suggestions: result.value };
}

/** Corrects the number of an accepted invoice, in this app only. */
export async function correctQuickInvoiceNumberAction(
  input: InvoiceNumberCorrection,
): Promise<QuickNumberCorrectionState> {
  const result = await run((actor) => correctInvoiceNumber(correctionSchema.parse(input), actor));
  if ("error" in result) return { status: "error", message: result.error };
  const { sharedWith } = result.value;
  if (sharedWith.length > 0) return { status: "shared", months: sharedWith };
  return succeed("numberCorrected");
}

/** What each cost type would get of a payslip. Nothing is approved or sent with it. */
export async function getQuickPayslipSplitAction(
  input: QuickPayslipInput,
): Promise<QuickPayslipSplitState> {
  const result = await run(async (actor, today) => {
    return getPayslipSplit({ ...payslipSchema.parse(input), today }, actor);
  });
  return "error" in result
    ? { status: "error", message: result.error }
    : { status: "success", split: result.value };
}

/** Approves the split the admin has just looked at. The next tick of the dispatcher sends it. */
export async function approveQuickPayslipAction(
  input: QuickPayslipInput & { fingerprint: string },
): Promise<QuickActionState> {
  return write("payslipQueued", (actor, today) =>
    approvePayslip({ ...approvalSchema.parse(input), today }, actor),
  );
}

type Success =
  | "fetched"
  | "saved"
  | "queued"
  | "payslipQueued"
  | "itemConfirmed"
  | "itemRuledOut"
  | "numberCorrected";

async function write(success: Success, work: Work<unknown>): Promise<QuickActionState> {
  const result = await run(work);
  if ("error" in result) return { status: "error", message: result.error };
  return succeed(success);
}

async function succeed(success: Success): Promise<QuickActionState> {
  for (const path of [
    QUICK_PREVIEW_PATH,
    QUICK_PAYSLIPS_PATH,
    QUICK_INVOICES_PATH,
    QUICK_PAIRING_PATH,
  ]) {
    revalidatePath(path);
  }
  const t = await getTranslations("QuickSplit");
  return { status: "success", message: t(`pairing.success.${success}`) };
}

type Work<Value> = (actor: QuickActor, today: string) => Promise<Value>;

/** Only for an admin, and without a detail of what went wrong in the log: it may be pay data. */
async function run<Value>(work: Work<Value>): Promise<{ value: Value } | { error: string }> {
  const t = await getTranslations("QuickSplit");

  try {
    const { member } = await requireAdminAppMemberForAction();
    const requestHeaders = await headers();
    const requestMetadata = {
      ipAddress: requestHeaders.get("x-forwarded-for"),
      userAgent: requestHeaders.get("user-agent"),
    };
    const today = getTodayIsoInTimezone(member.timezone);
    return { value: await work({ actorMemberId: member.id, requestMetadata }, today) };
  } catch (error) {
    if (error instanceof AuthenticationError || error instanceof AuthorizationError) {
      return { error: t("pairing.errors.notAllowed") };
    }
    if (error instanceof z.ZodError) return { error: t("pairing.errors.fixFields") };
    if (error instanceof QuickError) return { error: t(`quickErrors.${error.code}`) };
    console.error("[quick] action failed", error instanceof Error ? error.name : "unknown");
    return { error: t("pairing.errors.failed") };
  }
}
