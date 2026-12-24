"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import {
  MarginError,
  removeEmployerContribution,
  saveExchangeRates,
  setEmployerContribution,
  type ExchangeRateInput,
} from "@/src/server/margin";

import type { MarginActionState } from "./actions.types";

const text = z.string().trim().max(20);
const contributionSchema = z.object({ month: text, percent: text });
const exchangeRatesSchema = z
  .array(z.object({ month: text, currencyCode: text, hufRate: text }))
  .max(500);

type Actor = Parameters<typeof setEmployerContribution>[1];

export async function setEmployerContributionAction(input: {
  month: string;
  percent: string;
}): Promise<MarginActionState> {
  return write("contributionSaved", (actor) =>
    setEmployerContribution(contributionSchema.parse(input), actor),
  );
}

export async function removeEmployerContributionAction(id: string): Promise<MarginActionState> {
  return write("contributionRemoved", (actor) =>
    removeEmployerContribution(z.uuid().parse(id), actor),
  );
}

export async function saveExchangeRatesAction(
  rates: ExchangeRateInput[],
): Promise<MarginActionState> {
  return write("ratesSaved", (actor) => saveExchangeRates(exchangeRatesSchema.parse(rates), actor));
}

async function write(
  success: "contributionSaved" | "contributionRemoved" | "ratesSaved",
  work: (actor: Actor) => Promise<unknown>,
): Promise<MarginActionState> {
  const t = await getTranslations("MarginReport");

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
    revalidatePath("/admin/reports/margin");
    return { status: "success", message: t(`success.${success}`) };
  } catch (error) {
    if (error instanceof AuthenticationError || error instanceof AuthorizationError) {
      return { status: "error", message: t("errors.notAllowed") };
    }
    if (error instanceof z.ZodError) return { status: "error", message: t("errors.fixFields") };
    if (error instanceof MarginError) {
      return { status: "error", message: t(`errors.${error.code}`) };
    }
    console.error("[margin] action failed", error instanceof Error ? error.name : "unknown");
    return { status: "error", message: t("errors.failed") };
  }
}
