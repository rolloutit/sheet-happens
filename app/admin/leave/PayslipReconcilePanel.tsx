"use client";

import { FileSearch } from "lucide-react";
import { useState, useTransition } from "react";

import { Button } from "@/src/components/ui/Button";
import { cn } from "@/src/lib/utils";
import { reconcileLeaveFromPayslipsAction } from "./actions";
import { initialReconcileLeaveActionState } from "./reconcile-state";
import { usePayslipReconcileText } from "./use-payslip-reconcile-text";
import { useLeaveText } from "@/app/leave/use-leave-labels";

/**
 * Aligns every employee's allowance and used days to their latest payslip, then lists per person
 * what it did: matched, changed (with the numbers) or skipped (with the reason).
 */
export function PayslipReconcilePanel() {
  const { t } = useLeaveText();
  const { describe } = usePayslipReconcileText();
  const [state, setState] = useState(initialReconcileLeaveActionState);
  const [pending, startTransition] = useTransition();

  const run = () =>
    startTransition(async () => {
      setState(await reconcileLeaveFromPayslipsAction());
    });

  const counts = { matched: 0, updated: 0, skipped: 0 };
  for (const { outcome } of state.results) counts[outcome.status] += 1;

  return (
    <div className="grid gap-3 rounded-[var(--radius-lg)] border border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-sm text-muted-foreground">{t("payslipReconcile.hint")}</p>
        <Button
          type="button"
          variant="soft"
          icon={FileSearch}
          loading={pending}
          className="h-auto min-h-10 whitespace-normal py-2"
          onClick={run}
        >
          {t("payslipReconcile.action")}
        </Button>
      </div>

      {state.status === "error" ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {state.message}
        </p>
      ) : null}

      {state.status === "success" ? (
        <section aria-label={t("payslipReconcile.resultTitle")} className="grid gap-2">
          <h3 className="font-ui text-sm font-semibold text-foreground">
            {t("payslipReconcile.resultTitle")}
          </h3>
          <p role="status" className="text-sm text-muted-foreground">
            {t("payslipReconcile.summary", counts)}
          </p>
          <ul className="grid gap-1.5 text-sm">
            {state.results.map(({ memberId, memberName, outcome }) => {
              const { kind, text } = describe(outcome);
              return (
                <li
                  key={memberId}
                  className={cn(
                    "rounded-[var(--radius-md)] px-3 py-2",
                    kind === "skipped" ? "bg-warning-soft/60" : "bg-secondary/50",
                  )}
                >
                  <span className="font-medium text-foreground">{memberName}</span>
                  <span className="text-muted-foreground"> · {text}</span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
