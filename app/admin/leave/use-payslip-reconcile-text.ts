"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback } from "react";

import { formatMonthLabel } from "@/src/lib/formatting";
import type { BalanceNumbers, PayslipReconcileOutcome } from "@/src/server/leave";

export type PayslipOutcomeText = {
  kind: PayslipReconcileOutcome["status"];
  text: string;
};

/**
 * The words for what a payslip did to someone's leave balance, shared by the upload's toast and the
 * bulk result list so both describe the same outcome the same way.
 */
export function usePayslipReconcileText() {
  const t = useTranslations("Leave.payslipReconcile");
  const locale = useLocale();

  const describe = useCallback(
    (outcome: PayslipReconcileOutcome): PayslipOutcomeText => {
      const days = (halfDays: number | null) =>
        halfDays === null ? t("notSet") : t("days", { count: halfDays / 2 });
      const month = (asOfMonth: string) => formatMonthLabel(`${asOfMonth}-01`, locale);

      if (outcome.status === "skipped") {
        return { kind: "skipped", text: t("skipped", { reason: t(`reasons.${outcome.reason}`) }) };
      }

      if (outcome.status === "matched") {
        return {
          kind: "matched",
          text: t("matched", {
            month: month(outcome.asOfMonth),
            total: days(outcome.numbers.allowanceHalfDays),
            used: days(outcome.numbers.usedHalfDays),
            available: days(outcome.numbers.availableHalfDays),
          }),
        };
      }

      const { before, after } = outcome;
      const changes: string[] = [];
      if (outcome.allowance === "set") {
        changes.push(t("change.allowanceSet", { to: days(after.allowanceHalfDays) }));
      } else if (before.allowanceHalfDays !== after.allowanceHalfDays) {
        changes.push(
          t("change.allowanceChanged", {
            from: days(before.allowanceHalfDays),
            to: days(after.allowanceHalfDays),
          }),
        );
      }
      pushChange(changes, "used", before, after, days, t);
      pushChange(changes, "available", before, after, days, t);

      return {
        kind: "updated",
        text: t("updated", { month: month(outcome.asOfMonth), changes: changes.join("; ") }),
      };
    },
    [locale, t],
  );

  return { describe };
}

function pushChange(
  changes: string[],
  field: "used" | "available",
  before: BalanceNumbers,
  after: BalanceNumbers,
  days: (halfDays: number | null) => string,
  t: ReturnType<typeof useTranslations>,
) {
  const key = field === "used" ? "usedHalfDays" : "availableHalfDays";
  if (before[key] === after[key]) return;
  changes.push(t(`change.${field}`, { from: days(before[key]), to: days(after[key]) }));
}
