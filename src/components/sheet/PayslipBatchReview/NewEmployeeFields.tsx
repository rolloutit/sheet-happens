"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId } from "react";

import { Button } from "@/src/components/ui/Button";
import { DatePicker } from "@/src/components/ui/DatePicker";
import { Field } from "@/src/components/ui/Field";
import { Input } from "@/src/components/ui/Input";
import { Select } from "@/src/components/ui/Select";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import type { PayslipBatchNewEmployee } from "@/src/lib/payslip-batch";
import { WORK_SCHEDULE_PRESETS } from "@/src/lib/work-schedules";
import { cn } from "@/src/lib/utils";

/** What a payslip does not say about a new employee, with what it does say filled in. */
export function NewEmployeeFields({
  name,
  value,
  disabled,
  onChange,
  onCancel,
  className,
}: {
  name: string;
  value: PayslipBatchNewEmployee;
  disabled?: boolean;
  onChange: (value: PayslipBatchNewEmployee) => void;
  onCancel: () => void;
  className?: string;
}) {
  const t = useTranslations("Payslips.batch.newEmployee");
  const tSchedule = useTranslations("WorkSchedule");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const titleId = useId();
  const text = (field: "lastName" | "firstName" | "email") => (
    <Field label={t(field)} required>
      {({ id, describedBy, required }) => (
        <Input
          id={id}
          type={field === "email" ? "email" : "text"}
          value={value[field]}
          autoComplete="off"
          disabled={disabled}
          required={required}
          aria-describedby={describedBy}
          onChange={(event) => onChange({ ...value, [field]: event.target.value })}
        />
      )}
    </Field>
  );

  return (
    <section
      aria-labelledby={titleId}
      className={cn("grid gap-3 rounded-[var(--radius-md)] bg-secondary/60 p-3", className)}
    >
      <div>
        <h4 id={titleId} className="text-sm font-semibold text-foreground">
          {t("title", { name })}
        </h4>
        <p className="mt-1 text-sm text-muted-foreground">{t("hint")}</p>
      </div>
      <div className="grid items-start gap-3 sm:grid-cols-2">
        {text("lastName")}
        {text("firstName")}
      </div>
      {text("email")}
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <Field label={t("startDate")} required>
          {({ id, describedBy, required }) => (
            <DatePicker
              id={id}
              label={t("startDate")}
              locale={locale}
              value={value.startDate}
              disabled={disabled}
              required={required}
              aria-describedby={describedBy}
              labels={pickerLabels.date}
              onValueChange={(startDate) => onChange({ ...value, startDate: startDate ?? "" })}
            />
          )}
        </Field>
        <Field label={tSchedule("label")} required>
          {({ id, describedBy, required }) => (
            <Select
              id={id}
              label={tSchedule("label")}
              value={value.preset}
              disabled={disabled}
              required={required}
              aria-describedby={describedBy}
              labels={pickerLabels.combobox}
              options={WORK_SCHEDULE_PRESETS.map((preset) => ({
                value: preset,
                label: tSchedule(`presets.${preset}`),
              }))}
              onValueChange={(preset) =>
                onChange({ ...value, preset: preset as PayslipBatchNewEmployee["preset"] })
              }
            />
          )}
        </Field>
      </div>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="justify-self-start"
        disabled={disabled}
        onClick={onCancel}
      >
        {t("cancel")}
      </Button>
    </section>
  );
}
