"use client";

import { CircleCheck, CircleX, Eye, TriangleAlert, UserPlus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo } from "react";

import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { Checkbox } from "@/src/components/ui/Checkbox";
import { Combobox } from "@/src/components/ui/Combobox";
import { MonthPicker } from "@/src/components/ui/MonthPicker";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatMonthLabel } from "@/src/lib/formatting";
import {
  changePayslipBatchRow,
  employeesWithoutPayslip,
  isPayslipPersonOpen,
  viewPayslipBatchRows,
  type PayslipBatchRow,
  type PayslipBatchRowStatus,
  type PayslipBatchRowView,
} from "@/src/lib/payslip-batch";
import { cn } from "@/src/lib/utils";
import { NewEmployeeFields } from "./NewEmployeeFields";
import type { PayslipBatchReviewListProps } from "./PayslipBatchReviewList.types";

const STATUS = {
  matched: { icon: CircleCheck, className: "text-success", tone: "success" },
  check: { icon: TriangleAlert, className: "text-warning", tone: "warning" },
  unmatched: { icon: CircleX, className: "text-destructive-bright", tone: "danger" },
} as const;

/** Whose payslip is on which page, and why a page needs a look before it is uploaded. */
export function PayslipBatchReviewList({
  review,
  rows,
  openIndex,
  disabled,
  onRowChange,
  onOpen,
  className,
}: PayslipBatchReviewListProps) {
  const t = useTranslations("Payslips.batch");
  const views = viewPayslipBatchRows(rows, review.uploaded);
  const missing = employeesWithoutPayslip(review, rows);
  const counts = (["matched", "check", "unmatched"] as const).map((status) => ({
    status,
    count: views.filter((view) => view.status === status).length,
  }));

  return (
    <div className={cn("grid grid-cols-1 content-start gap-4", className)}>
      <div className="flex flex-wrap gap-2">
        {counts.map(({ status, count }) =>
          count > 0 ? (
            <Badge key={status} tone={STATUS[status].tone}>
              {t(`summary.${status}`, { count })}
            </Badge>
          ) : null,
        )}
      </div>

      <ul aria-label={t("listLabel")} className="grid grid-cols-1 gap-2">
        {rows.map((row, index) => (
          <ReviewRow
            key={row.item.pages.join("-")}
            row={row}
            view={views[index]!}
            review={review}
            open={openIndex === index}
            disabled={disabled}
            onChange={(next) => onRowChange(index, next)}
            onOpen={() => onOpen(index)}
          />
        ))}
      </ul>

      {missing.length > 0 ? (
        <section aria-labelledby="payslip-batch-missing" className="grid gap-2">
          <h3 id="payslip-batch-missing" className="text-sm font-semibold text-foreground">
            {t("missing.title", { count: missing.length })}
          </h3>
          <p className="text-sm text-muted-foreground">{t("missing.description")}</p>
          <ul className="flex flex-wrap gap-2">
            {missing.map((employee) => (
              <li
                key={employee.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary px-3 py-1.5 text-xs font-semibold text-foreground"
              >
                <CircleX className="size-3.5 text-destructive-bright" aria-hidden="true" />
                {employee.name}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ReviewRow({
  row,
  view,
  review,
  open,
  disabled,
  onChange,
  onOpen,
}: {
  row: PayslipBatchRow;
  view: PayslipBatchRowView;
  review: PayslipBatchReviewListProps["review"];
  open: boolean;
  disabled?: boolean;
  onChange: (row: PayslipBatchRow) => void;
  onOpen: () => void;
}) {
  const t = useTranslations("Payslips.batch");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const { item } = row;
  const pages = t("pages", { count: item.pages.length, pages: item.pages.join(", ") });
  const title = item.printedName ?? t("unnamed");
  const name = `${title}, ${pages}`;
  const employee = review.employees.find(({ id }) => id === row.memberId);
  const options = useMemo(
    () => review.employees.map(({ id, name, email }) => ({ value: id, label: name, meta: email })),
    [review.employees],
  );
  const month = row.month ? formatMonthLabel(`${row.month}-01`, locale) : null;
  const change = (next: Parameters<typeof changePayslipBatchRow>[1]) =>
    onChange(changePayslipBatchRow(row, next, review.uploaded));

  return (
    <li
      aria-label={name}
      className={cn(
        "grid grid-cols-1 gap-3 rounded-[var(--radius-md)] border bg-card p-3",
        open ? "border-accent" : "border-border",
      )}
    >
      <div className="flex items-start gap-3">
        <Checkbox
          className="mt-0.5"
          aria-label={t("include", { name })}
          checked={row.selected}
          disabled={disabled || view.status === "unmatched"}
          onCheckedChange={(checked) => onChange({ ...row, selected: checked === true })}
        />
        <StatusIcon status={view.status} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">{title}</p>
          <p className="text-xs text-muted-foreground">
            {[pages, month, employee && t("goesTo", { name: employee.name })]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          icon={Eye}
          aria-pressed={open}
          aria-label={t("openPages", { name })}
          onClick={onOpen}
        >
          <span className="hidden sm:inline">{t("open")}</span>
        </Button>
      </div>

      {view.reasons.length > 0 ? (
        <ul className="grid gap-1 pl-8 text-sm text-foreground">
          {view.reasons.map((reason) => (
            <li key={reason}>
              {t(`reasons.${reason}`, {
                name: employee?.name ?? title,
                month: month ?? "",
                mainMonth: review.month ? formatMonthLabel(`${review.month}-01`, locale) : "",
              })}
            </li>
          ))}
        </ul>
      ) : null}
      {view.chosenByHand && row.memberId ? (
        <p className="pl-8 text-sm text-muted-foreground">{t("chosenByHand")}</p>
      ) : null}

      {item.month === null ? (
        <MonthPicker
          className="pl-8"
          label={t("monthLabel", { name })}
          placeholder={t("monthPlaceholder")}
          locale={locale}
          value={row.month ?? undefined}
          disabled={disabled}
          labels={pickerLabels.month}
          onValueChange={(value) => change({ month: value ?? null })}
        />
      ) : null}

      {isPayslipPersonOpen(item) && !row.newEmployee ? (
        <div className="flex flex-wrap items-center gap-2 pl-8">
          <Combobox
            className="min-w-56 flex-1"
            label={t("personLabel", { name })}
            placeholder={t("personPlaceholder")}
            options={options}
            value={row.memberId ?? ""}
            disabled={disabled}
            labels={pickerLabels.combobox}
            onValueChange={(memberId) => change({ memberId: memberId || null })}
          />
          {item.newEmployee ? (
            <Button
              type="button"
              size="sm"
              variant="soft"
              icon={UserPlus}
              disabled={disabled}
              onClick={() =>
                change({ newEmployee: { ...item.newEmployee!, email: "", preset: "FULL_40" } })
              }
            >
              {t("newEmployee.add")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {row.newEmployee ? (
        <NewEmployeeFields
          className="ml-8"
          name={title}
          value={row.newEmployee}
          disabled={disabled}
          onChange={(newEmployee) => change({ newEmployee })}
          onCancel={() => change({ newEmployee: null })}
        />
      ) : null}
    </li>
  );
}

function StatusIcon({ status }: { status: PayslipBatchRowStatus }) {
  const t = useTranslations("Payslips.batch.status");
  const { icon: Icon, className } = STATUS[status];
  return <Icon className={cn("size-5 shrink-0", className)} role="img" aria-label={t(status)} />;
}
