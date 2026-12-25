"use client";

import { useLocale, useTranslations } from "next-intl";

import type { ContractKind } from "@/src/lib/contracts";
import { formatAmountWithCode, formatRate } from "@/src/lib/formatting";

/** `40 EUR/h` for a contractor's order, `345 000 HUF/hó` for an employee's amendment. */
export function usePayLabel() {
  const t = useTranslations("ClientBilling");
  const locale = useLocale();

  return (kind: ContractKind, pay: { amount: string; currencyCode: string }) =>
    kind === "order"
      ? formatRate(pay.amount, pay.currencyCode, locale)
      : t("perMonth", { amount: formatAmountWithCode(pay.amount, pay.currencyCode, locale) });
}
