"use client";

import { CalendarRange, Pencil, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";

import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { DatePicker } from "@/src/components/ui/DatePicker";
import { Field } from "@/src/components/ui/Field";
import { FormMessage } from "@/src/components/ui/FormMessage";
import { IconButton } from "@/src/components/ui/IconButton";
import { Select } from "@/src/components/ui/Select";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatDateRangeLabel } from "@/src/lib/formatting";
import { WORK_SCHEDULE_PRESETS, type WorkSchedulePresetValue } from "@/src/lib/work-schedules";
import { AllowanceForm } from "@/app/admin/leave/AllowanceForm";
import {
  changeScheduleAction,
  createSchedulePeriodAction,
  deleteSchedulePeriodAction,
  getMemberEmploymentAction,
  updateSchedulePeriodAction,
  type EmploymentActionState,
  type MemberEmployment,
} from "./employment-actions";

type Period = MemberEmployment["periods"][number];

/**
 * An employee's work schedule over time, which is also their employment record, and their yearly
 * vacation allowance. Loaded when the drawer opens; every change reloads it.
 */
export function EmploymentSection({
  memberId,
  todayDate,
}: {
  memberId: string;
  todayDate: string;
}) {
  const t = useTranslations("WorkSchedule");
  const [data, setData] = useState<MemberEmployment | null>(null);
  const [message, setMessage] = useState<EmploymentActionState | null>(null);
  const [editing, setEditing] = useState<Period | "new" | null>(null);
  const [pending, startAction] = useTransition();

  const reload = useCallback(() => {
    getMemberEmploymentAction(memberId).then(setData, () =>
      setMessage({ status: "error", message: t("errors.loadFailed") }),
    );
  }, [memberId, t]);

  useEffect(reload, [reload]);

  const act = (task: () => Promise<EmploymentActionState>, after?: () => void) =>
    startAction(async () => {
      const result = await task();
      setMessage(result);
      if (result.status === "success") {
        after?.();
        reload();
      }
    });

  const open = data?.periods.find((period) => period.validTo === null) ?? null;
  const thisYear = Number.parseInt(todayDate.slice(0, 4), 10);
  const allowanceYears = [thisYear, thisYear + 1];

  return (
    <section
      aria-labelledby={`employment-title-${memberId}`}
      className="grid gap-4 rounded-[var(--radius-lg)] border border-border bg-secondary/30 p-4"
    >
      <div>
        <p
          id={`employment-title-${memberId}`}
          className="flex items-center gap-2 font-ui text-sm font-semibold text-foreground"
        >
          <CalendarRange className="size-4" aria-hidden="true" />
          {t("title")}
        </p>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">{t("description")}</p>
      </div>

      {data === null ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : (
        <>
          {data.periods.length === 0 ? (
            <p className="text-sm text-warning">{t("none")}</p>
          ) : (
            <ul aria-label={t("periodsLabel")} className="grid gap-2">
              {data.periods.map((period) => (
                <PeriodRow
                  key={period.id}
                  period={period}
                  disabled={pending}
                  onEdit={() => setEditing(period)}
                  onDelete={() => act(() => deleteSchedulePeriodAction({ periodId: period.id }))}
                />
              ))}
            </ul>
          )}

          {editing ? (
            <PeriodEditor
              period={editing === "new" ? null : editing}
              todayDate={todayDate}
              pending={pending}
              onCancel={() => setEditing(null)}
              onSave={(values) =>
                act(
                  () =>
                    editing === "new"
                      ? createSchedulePeriodAction({ memberId, ...values })
                      : updateSchedulePeriodAction({ periodId: editing.id, ...values }),
                  () => setEditing(null),
                )
              }
            />
          ) : open ? (
            <ChangeFromForm
              current={open.preset}
              minDate={open.validFrom}
              todayDate={todayDate}
              pending={pending}
              onSave={(preset, from) => act(() => changeScheduleAction({ memberId, preset, from }))}
            />
          ) : (
            <div>
              <Button type="button" size="sm" variant="soft" onClick={() => setEditing("new")}>
                {t("addPeriod")}
              </Button>
            </div>
          )}

          {message ? (
            <FormMessage tone={message.status === "error" ? "error" : "success"}>
              {message.message}
            </FormMessage>
          ) : null}

          <div className="grid gap-4 border-t border-border pt-4">
            <p className="font-ui text-sm font-semibold text-foreground">{t("allowanceTitle")}</p>
            {allowanceYears.map((year) => {
              const current = data.allowances.find((allowance) => allowance.year === year);
              return (
                <AllowanceForm
                  key={`${year}-${current?.halfDays ?? "unset"}`}
                  memberId={memberId}
                  year={year}
                  halfDays={current?.halfDays ?? null}
                  note={current?.note ?? null}
                  onSaved={reload}
                />
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

function PeriodRow({
  period,
  disabled,
  onEdit,
  onDelete,
}: {
  period: Period;
  disabled: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const t = useTranslations("WorkSchedule");
  const locale = useLocale();
  const [confirming, setConfirming] = useState(false);

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-card px-3 py-2 text-sm">
      <span className="grid gap-0.5">
        <span className="font-medium text-foreground">{t(`presets.${period.preset}`)}</span>
        <span className="text-xs text-muted-foreground">
          {period.validTo
            ? formatDateRangeLabel(period.validFrom, period.validTo, locale)
            : t("openFrom", {
                date: formatDateRangeLabel(period.validFrom, period.validFrom, locale),
              })}
        </span>
      </span>
      <span className="flex items-center gap-1">
        {period.needsReview ? <Badge tone="warning">{t("needsReview")}</Badge> : null}
        <IconButton
          icon={Pencil}
          size="sm"
          variant="ghost"
          label={t("edit")}
          disabled={disabled}
          onClick={onEdit}
        />
        {confirming ? (
          <>
            <Button type="button" size="sm" variant="danger" disabled={disabled} onClick={onDelete}>
              {t("deleteConfirm")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              {t("cancel")}
            </Button>
          </>
        ) : (
          <IconButton
            icon={Trash2}
            size="sm"
            variant="ghost"
            label={t("delete")}
            disabled={disabled}
            onClick={() => setConfirming(true)}
          />
        )}
      </span>
    </li>
  );
}

function usePresetOptions() {
  const t = useTranslations("WorkSchedule");
  return WORK_SCHEDULE_PRESETS.map((preset) => ({ value: preset, label: t(`presets.${preset}`) }));
}

function ChangeFromForm({
  current,
  minDate,
  todayDate,
  pending,
  onSave,
}: {
  current: WorkSchedulePresetValue;
  minDate: string;
  todayDate: string;
  pending: boolean;
  onSave: (preset: WorkSchedulePresetValue, from: string) => void;
}) {
  const t = useTranslations("WorkSchedule");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const options = usePresetOptions();
  const [preset, setPreset] = useState<WorkSchedulePresetValue>(current);
  const [from, setFrom] = useState(todayDate < minDate ? minDate : todayDate);

  return (
    <div className="grid gap-3">
      <p className="text-xs font-semibold text-muted-foreground">{t("changeTitle")}</p>
      <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <Field label={t("label")}>
          {({ id }) => (
            <Select
              id={id}
              label={t("label")}
              value={preset}
              searchable={false}
              options={options}
              onValueChange={(value) => setPreset(value as WorkSchedulePresetValue)}
            />
          )}
        </Field>
        <Field label={t("changeFrom")}>
          {({ id }) => (
            <DatePicker
              id={id}
              label={t("changeFrom")}
              locale={locale}
              value={from}
              min={minDate}
              labels={pickerLabels.date}
              onValueChange={(value) => setFrom(value ?? from)}
            />
          )}
        </Field>
        <Button
          type="button"
          size="sm"
          disabled={pending || preset === current}
          onClick={() => onSave(preset, from)}
        >
          {t("changeAction")}
        </Button>
      </div>
    </div>
  );
}

function PeriodEditor({
  period,
  todayDate,
  pending,
  onCancel,
  onSave,
}: {
  period: Period | null;
  todayDate: string;
  pending: boolean;
  onCancel: () => void;
  onSave: (values: {
    preset: WorkSchedulePresetValue;
    validFrom: string;
    validTo: string | null;
  }) => void;
}) {
  const t = useTranslations("WorkSchedule");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const options = usePresetOptions();
  const [preset, setPreset] = useState<WorkSchedulePresetValue>(period?.preset ?? "FULL_40");
  const [validFrom, setValidFrom] = useState(period?.validFrom ?? todayDate);
  const [validTo, setValidTo] = useState<string | undefined>(period?.validTo ?? undefined);

  return (
    <div className="grid gap-3 rounded-[var(--radius-md)] border border-accent-line bg-card p-3">
      <p className="text-xs font-semibold text-muted-foreground">
        {period ? t("editTitle") : t("addPeriod")}
      </p>
      <Field label={t("label")}>
        {({ id }) => (
          <Select
            id={id}
            label={t("label")}
            value={preset}
            searchable={false}
            options={options}
            onValueChange={(value) => setPreset(value as WorkSchedulePresetValue)}
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("validFrom")} required>
          {({ id }) => (
            <DatePicker
              id={id}
              label={t("validFrom")}
              locale={locale}
              value={validFrom}
              labels={pickerLabels.date}
              onValueChange={(value) => setValidFrom(value ?? validFrom)}
            />
          )}
        </Field>
        <Field label={t("validTo")} hint={t("validToHint")}>
          {({ id, describedBy }) => (
            <DatePicker
              id={id}
              label={t("validTo")}
              locale={locale}
              value={validTo}
              min={validFrom}
              clearable
              labels={pickerLabels.date}
              aria-describedby={describedBy}
              onValueChange={setValidTo}
            />
          )}
        </Field>
      </div>
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          disabled={pending}
          onClick={() => onSave({ preset, validFrom, validTo: validTo ?? null })}
        >
          {t("save")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </div>
  );
}
