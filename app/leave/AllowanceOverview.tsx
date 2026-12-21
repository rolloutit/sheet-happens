"use client";

import { Palmtree } from "lucide-react";

import { formatMonthLabel } from "@/src/lib/formatting";
import { cn } from "@/src/lib/utils";
import type { AllowanceSummary } from "@/src/server/leave/allowance";
import { useLeaveText } from "./use-leave-labels";

/** The employee's own vacation allowance: per year, what is set, used, planned and left. */
export function AllowanceOverview({ allowances }: { allowances: AllowanceSummary[] }) {
  const { t, workdays, locale } = useLeaveText();
  if (allowances.length === 0) return null;

  return (
    <section aria-labelledby="leave-allowance-heading" className="grid gap-3">
      <h2
        id="leave-allowance-heading"
        className="flex items-center gap-2 font-ui text-base font-semibold text-foreground"
      >
        <Palmtree className="size-4 text-accent" aria-hidden="true" />
        {t("allowance.title")}
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {allowances.map((summary) => {
          const days = (halfDays: number) => workdays(halfDays / 2);
          const negative = summary.remainingHalfDays !== null && summary.remainingHalfDays < 0;
          return (
            <section
              key={summary.year}
              aria-label={t("allowance.yearLabel", { year: summary.year })}
              className={cn(
                "grid gap-2 rounded-[var(--radius-lg)] border bg-card px-4 py-3",
                negative ? "border-warning/45" : "border-border",
              )}
            >
              <h3 className="font-ui text-sm font-semibold text-foreground">{summary.year}</h3>
              {summary.allowanceHalfDays === null ? (
                <p className="text-sm text-muted-foreground">{t("allowance.notSet")}</p>
              ) : (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">{t("allowance.total")}</dt>
                  <dd className="text-right font-medium">{days(summary.allowanceHalfDays)}</dd>
                  <dt className="text-muted-foreground">{t("allowance.used")}</dt>
                  <dd className="text-right">{days(summary.usedHalfDays)}</dd>
                  <dt className="text-muted-foreground">{t("allowance.planned")}</dt>
                  <dd className="text-right">{days(summary.plannedHalfDays)}</dd>
                  <dt className="font-semibold text-foreground">{t("allowance.remaining")}</dt>
                  <dd
                    className={cn(
                      "text-right font-ui font-semibold",
                      negative ? "text-base font-bold text-destructive" : "text-foreground",
                    )}
                  >
                    {days(summary.remainingHalfDays ?? 0)}
                  </dd>
                </dl>
              )}
              {summary.statement ? (
                <p className="text-xs text-muted-foreground">
                  {t("allowance.payslipBasis", {
                    month: formatMonthLabel(
                      `${summary.statement.asOfMonth.slice(0, 7)}-01`,
                      locale,
                    ),
                  })}
                </p>
              ) : null}
              {summary.holidaysUnknown ? (
                <p className="text-xs text-muted-foreground">{t("allowance.holidaysUnknown")}</p>
              ) : null}
            </section>
          );
        })}
      </div>
    </section>
  );
}
