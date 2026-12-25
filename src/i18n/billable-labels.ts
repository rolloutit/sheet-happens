"use client";

import { useTranslations } from "next-intl";

import type { BillableToggleLabels } from "@/src/components/sheet/BillableToggle";

/** The `$` toggle's texts, the same wherever it appears. */
export function useBillableLabels(): BillableToggleLabels {
  const t = useTranslations("Billable");

  return { toggle: t("toggle"), about: t("about"), explanation: t("explanation") };
}
