import type { getTranslations } from "next-intl/server";

import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import { ClientBillingError } from "@/src/server/client-billing";
import { RateManagementError } from "@/src/server/rates";
import { SalaryError } from "@/src/server/salaries";

import type { ClientBillingActionState } from "./client-billing-actions.types";

type Translator = Awaited<ReturnType<typeof getTranslations<"ClientBilling">>>;

/** Turns a refusal into the admin's own language. Anything unexpected is logged and stays vague. */
export function mapClientBillingError(
  error: unknown,
  t: Translator,
  fallback: "failed" | "loadFailed" = "failed",
): ClientBillingActionState & { status: "error" } {
  if (error instanceof AuthenticationError || error instanceof AuthorizationError) {
    return { status: "error", message: t("errors.notAllowed") };
  }

  if (error instanceof ClientBillingError) {
    const section = error.code.startsWith("client_")
      ? "client"
      : error.code === "internal_unchanged" || error.code === "submitted_month"
        ? "internal"
        : undefined;
    return { status: "error", message: t(`errors.${error.code}`), section };
  }

  if (error instanceof RateManagementError && error.code) {
    return { status: "error", message: t(`errors.${error.code}`), section: "internal" };
  }

  if (error instanceof SalaryError) {
    switch (error.code) {
      case "not_found":
      case "invalid_amount":
      case "invalid_currency":
      case "invalid_date":
        return { status: "error", message: t(`errors.${error.code}`), section: "salary" };
      default:
        return { status: "error", message: t(`errors.salary_${error.code}`), section: "salary" };
    }
  }

  // The name only: the message of a database error can quote the row, and the row holds a rate.
  console.error("[client-billing] action failed", error instanceof Error ? error.name : "unknown");
  return { status: "error", message: t(`errors.${fallback}`) };
}
