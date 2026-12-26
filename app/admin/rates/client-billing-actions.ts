"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { isDateValue } from "@/src/lib/date-values";
import { isSupportedCurrencyCode, normalizeCurrencyCode } from "@/src/lib/member-preferences";
import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import {
  addProjectFee,
  changePay,
  getLastClientRate,
  getPayChangeContext,
  listProjectFees,
  removeClientRatePeriod,
  removeProjectFee,
  type ActorContext,
  type ChangePayInput,
  type PayChangeContext,
  type ProjectFeeRow,
} from "@/src/server/client-billing";
import { removeBaseSalary } from "@/src/server/salaries";
import {
  listSalaryProposals,
  saveFirstSalaries,
  type FirstSalary,
  type SalaryProposal,
} from "@/src/server/salaries/payslip-salaries";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";

import type {
  ClientBillingActionState,
  ClientBillingReadState,
  ProjectFeeActionInput,
} from "./client-billing-actions.types";
import { mapClientBillingError } from "./client-billing-errors";

const idSchema = z.uuid();
const noteSchema = z.string().trim().max(1000);
const moneyShape = {
  currencyCode: z.string().transform(normalizeCurrencyCode).refine(isSupportedCurrencyCode),
};
const amountSchema = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,2})?$/);
const rateChangeSchema = z.object({
  validFrom: z.string().refine(isDateValue),
  hourlyRate: amountSchema,
  ...moneyShape,
});
const salaryChangeSchema = z.object({
  validFrom: z.string().refine(isDateValue),
  amount: amountSchema,
  ...moneyShape,
  previous: z
    .object({ validFrom: z.string().refine(isDateValue), amount: amountSchema })
    .nullable(),
});
const firstSalariesSchema = z
  .array(
    z.object({
      memberId: idSchema,
      validFrom: z.string().refine(isDateValue),
      amount: amountSchema,
    }),
  )
  .max(500);
const changePaySchema = z.object({
  memberId: idSchema,
  projectAssignmentId: idSchema.nullable(),
  internal: rateChangeSchema.nullable(),
  client: rateChangeSchema.nullable(),
  salary: salaryChangeSchema.nullish(),
  note: noteSchema.nullish(),
});
const projectFeeSchema = z.object({
  projectId: idSchema,
  feeDate: z.string().refine(isDateValue),
  amount: amountSchema,
  ...moneyShape,
  note: noteSchema,
});

/** The dialog loads this when it opens, so no list page carries everybody's rates for it. */
export async function getPayChangeContextAction(
  memberId: string,
  assignmentId?: string,
): Promise<ClientBillingReadState<PayChangeContext>> {
  return read(async (admin) =>
    getPayChangeContext({
      memberId: idSchema.parse(memberId),
      assignmentId: assignmentId ? idSchema.parse(assignmentId) : undefined,
      today: getTodayIsoInTimezone(admin.timezone),
    }),
  );
}

export async function getLastClientRateAction(memberId: string, projectId: string) {
  return read(async () =>
    getLastClientRate({
      memberId: idSchema.parse(memberId),
      projectId: idSchema.parse(projectId),
    }),
  );
}

export async function getProjectFeesAction(
  projectId: string,
): Promise<ClientBillingReadState<ProjectFeeRow[]>> {
  return read(async () => listProjectFees(idSchema.parse(projectId)));
}

export async function changePayAction(input: ChangePayInput): Promise<ClientBillingActionState> {
  return write("payChanged", (actor) => changePay(changePaySchema.parse(input), actor));
}

export async function removeClientRateAction(
  ratePeriodId: string,
): Promise<ClientBillingActionState> {
  return write("clientRateRemoved", (actor) =>
    removeClientRatePeriod(idSchema.parse(ratePeriodId), actor),
  );
}

export async function removeBaseSalaryAction(periodId: string): Promise<ClientBillingActionState> {
  return write("salaryRemoved", (actor) => removeBaseSalary(idSchema.parse(periodId), actor));
}

/** Reads the payslips of everybody without a base salary, so it runs when an admin asks for it. */
export async function getSalaryProposalsAction(): Promise<
  ClientBillingReadState<SalaryProposal[]>
> {
  return read(async () => listSalaryProposals());
}

export async function saveFirstSalariesAction(
  salaries: FirstSalary[],
): Promise<ClientBillingActionState> {
  return write(
    "salariesAdded",
    (actor) => saveFirstSalaries(firstSalariesSchema.parse(salaries), actor),
    { count: salaries.length },
  );
}

export async function addProjectFeeAction(
  input: ProjectFeeActionInput,
): Promise<ClientBillingActionState> {
  return write("feeAdded", (actor) => addProjectFee(projectFeeSchema.parse(input), actor));
}

export async function removeProjectFeeAction(feeId: string): Promise<ClientBillingActionState> {
  return write("feeRemoved", (actor) => removeProjectFee(idSchema.parse(feeId), actor));
}

async function read<T>(
  work: (admin: { timezone: string }) => Promise<T>,
): Promise<ClientBillingReadState<T>> {
  try {
    const { member } = await requireAdminAppMemberForAction();
    return { status: "success", data: await work(member) };
  } catch (error) {
    const t = await getTranslations("ClientBilling");
    return { status: "error", message: mapClientBillingError(error, t, "loadFailed").message };
  }
}

async function write(
  success:
    | "payChanged"
    | "clientRateRemoved"
    | "salaryRemoved"
    | "salariesAdded"
    | "feeAdded"
    | "feeRemoved",
  work: (actor: ActorContext) => Promise<unknown>,
  { count = 1 }: { count?: number } = {},
): Promise<ClientBillingActionState> {
  const t = await getTranslations("ClientBilling");

  try {
    const { member } = await requireAdminAppMemberForAction();
    const requestHeaders = await headers();
    await work({
      actorMemberId: member.id,
      requestMetadata: {
        ipAddress: requestHeaders.get("x-forwarded-for"),
        userAgent: requestHeaders.get("user-agent"),
      },
    });
    revalidatePath("/admin/rates");
    revalidatePath("/admin/projects");
    revalidatePath("/dashboard");
    return { status: "success", message: t(`success.${success}`, { count }) };
  } catch (error) {
    if (error instanceof z.ZodError) return { status: "error", message: t("errors.fixFields") };
    return mapClientBillingError(error, t);
  }
}
