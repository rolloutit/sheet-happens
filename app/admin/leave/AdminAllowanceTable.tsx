"use client";

import { Pencil } from "lucide-react";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import { IconButton } from "@/src/components/ui/IconButton";
import { Select } from "@/src/components/ui/Select";
import { formatMonthLabel } from "@/src/lib/formatting";
import { cn } from "@/src/lib/utils";
import { useLeaveText } from "@/app/leave/use-leave-labels";
import { AllowanceForm } from "./AllowanceForm";
import { PayslipReconcilePanel } from "./PayslipReconcilePanel";

export type AdminAllowanceRow = {
  memberId: string;
  memberName: string;
  allowanceHalfDays: number | null;
  note: string | null;
  usedHalfDays: number;
  plannedHalfDays: number;
  remainingHalfDays: number | null;
  /** `YYYY-MM` of the payslip these numbers are based on, if any. */
  statementMonth: string | null;
};

export type AdminAllowanceTableProps = {
  year: number;
  years: number[];
  rows: AdminAllowanceRow[];
  holidaysUnknown: boolean;
};

/**
 * Every employee's vacation allowance for one year, with what is used, planned and left. Rows
 * without an allowance or below zero stand out; each row edits in a small dialog.
 */
export function AdminAllowanceTable({
  year,
  years,
  rows,
  holidaysUnknown,
}: AdminAllowanceTableProps) {
  const { t, workdays, locale } = useLeaveText();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [editing, setEditing] = useState<AdminAllowanceRow | null>(null);
  const days = (halfDays: number) => workdays(halfDays / 2);

  const changeYear = (next: string) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("year", next);
    router.push(`/admin/leave?${params.toString()}` as Route, { scroll: false });
  };

  return (
    <section aria-labelledby="admin-allowance-heading" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="admin-allowance-heading"
          className="font-ui text-base font-semibold text-foreground"
        >
          {t("allowance.adminTitle")}
        </h2>
        <Select
          aria-label={t("allowance.yearSelect")}
          value={String(year)}
          onValueChange={changeYear}
          options={years.map((option) => ({ value: String(option), label: String(option) }))}
        />
      </div>
      <PayslipReconcilePanel />
      {holidaysUnknown ? (
        <p className="text-xs text-muted-foreground">{t("allowance.holidaysUnknown")}</p>
      ) : null}
      {/* `relative` keeps the sr-only header, which is absolutely positioned, inside the scroll box. */}
      <div className="relative overflow-x-auto rounded-[var(--radius-lg)] border border-border">
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left font-ui text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-semibold">
                {t("allowance.columns.member")}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                {t("allowance.total")}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                {t("allowance.used")}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                {t("allowance.planned")}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                {t("allowance.remaining")}
              </th>
              <th scope="col" className="px-3 py-2">
                <span className="sr-only">{t("allowance.columns.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const unset = row.allowanceHalfDays === null;
              const negative = row.remainingHalfDays !== null && row.remainingHalfDays < 0;
              return (
                <tr
                  key={row.memberId}
                  className={cn(
                    "border-t border-border",
                    (unset || negative) && "bg-warning-soft/60",
                  )}
                >
                  <th scope="row" className="px-3 py-2 text-left font-medium text-foreground">
                    {row.memberName}
                    {row.statementMonth ? (
                      <span className="block text-xs font-normal text-muted-foreground">
                        {t("allowance.payslipBasis", {
                          month: formatMonthLabel(`${row.statementMonth}-01`, locale),
                        })}
                      </span>
                    ) : null}
                    {row.note ? (
                      <span className="block text-xs font-normal text-muted-foreground">
                        {row.note}
                      </span>
                    ) : null}
                  </th>
                  <td className="px-3 py-2 text-right">
                    {unset ? t("allowance.notSetShort") : days(row.allowanceHalfDays!)}
                  </td>
                  <td className="px-3 py-2 text-right">{days(row.usedHalfDays)}</td>
                  <td className="px-3 py-2 text-right">{days(row.plannedHalfDays)}</td>
                  <td
                    className={cn(
                      "px-3 py-2 text-right font-semibold",
                      negative ? "text-base font-bold text-destructive" : "text-foreground",
                    )}
                  >
                    {row.remainingHalfDays === null ? "–" : days(row.remainingHalfDays)}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <IconButton
                      icon={Pencil}
                      label={t("allowance.editFor", { name: row.memberName })}
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditing(row)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent closeLabel={t("actions.close")} className="sm:max-w-md">
          {editing ? (
            <>
              <DialogHeader>
                <DialogTitle>{t("allowance.editTitle", { name: editing.memberName })}</DialogTitle>
                <DialogDescription>{t("allowance.editDescription", { year })}</DialogDescription>
              </DialogHeader>
              <AllowanceForm
                memberId={editing.memberId}
                year={year}
                halfDays={editing.allowanceHalfDays}
                note={editing.note}
                onSaved={() => setEditing(null)}
              />
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
