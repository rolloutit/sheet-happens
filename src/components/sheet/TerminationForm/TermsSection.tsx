"use client";

import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { usePickerLabels } from "@/src/i18n/picker-labels";
import {
  MAX_NOTICE_DAYS,
  noticePlan,
  severanceOf,
  statutoryNoticeDays,
  type EmployerNoticeInput,
} from "@/src/lib/contracts";
import { isDateValue } from "@/src/lib/date-values";
import { formatDateLabel } from "@/src/lib/formatting";
import { Card } from "../../ui/Card";
import { DatePicker } from "../../ui/DatePicker";
import { Field } from "../../ui/Field";
import { FormSection } from "../../ui/FormSection";
import { Input } from "../../ui/Input";
import { Select } from "../../ui/Select";
import { toInput } from "./termination-state";
import type { SectionProps } from "./TerminationForm";

type DayField = "issuedOn" | "lastDay" | "lastWorkingDay" | "noticeFrom";

/** When it ends, and what the law makes of that. */
export function TermsSection({
  state,
  pending,
  idOf,
  errorOf,
  onChange,
  employedSince,
  remainingLeaveDays,
}: SectionProps & { employedSince: string; remainingLeaveDays: number | null }) {
  const t = useTranslations("Termination.form");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const input = toInput(state, employedSince);
  const statutory = statutoryNoticeDays(employedSince, state.issuedOn);
  const tooShort =
    input.kind === "employerNotice" && state.noticeDays !== "" && input.noticeDays < statutory;

  const dayField = (field: DayField, label: string, value: string, hint?: string, min?: string) => (
    <Field id={idOf(field)} label={label} hint={hint} error={errorOf(field)}>
      {({ id, describedBy, invalid }) => (
        <DatePicker
          id={id}
          label={label}
          locale={locale}
          value={value}
          min={min || undefined}
          clearable={false}
          disabled={pending}
          invalid={invalid}
          aria-describedby={describedBy}
          labels={pickerLabels.date}
          onValueChange={(day) => onChange({ [field]: day ?? "" })}
        />
      )}
    </Field>
  );

  return (
    <Card>
      <FormSection title={t("dates")}>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          {dayField(
            "issuedOn",
            t(`issuedOn.${input.kind}`),
            state.issuedOn,
            t(`issuedOnHint.${input.kind}`),
          )}
          {input.kind === "mutualTermination" ? (
            <>
              {dayField("lastDay", t("lastDay"), input.lastDay, undefined, input.issuedOn)}
              {dayField(
                "lastWorkingDay",
                t("lastWorkingDay"),
                input.lastWorkingDay,
                t("lastWorkingDayHint"),
              )}
            </>
          ) : (
            <>
              {dayField(
                "noticeFrom",
                t("noticeFrom"),
                input.noticeFrom,
                t("noticeFromHint"),
                input.issuedOn,
              )}
              <Field
                id={idOf("noticeDays")}
                label={t("noticeDays")}
                hint={
                  tooShort
                    ? t("noticeTooShort", { days: statutory })
                    : t("noticeDaysHint", { days: statutory })
                }
                error={errorOf("noticeDays")}
              >
                {({ id, describedBy, invalid }) => (
                  <Input
                    id={id}
                    type="number"
                    inputMode="numeric"
                    min={30}
                    max={MAX_NOTICE_DAYS}
                    value={state.noticeDays}
                    placeholder={String(statutory)}
                    disabled={pending}
                    invalid={invalid}
                    aria-describedby={describedBy}
                    onChange={(event) => onChange({ noticeDays: event.target.value })}
                  />
                )}
              </Field>
              <Field label={t("release")}>
                {({ id }) => (
                  <Select
                    id={id}
                    label={t("release")}
                    value={state.release}
                    disabled={pending}
                    options={(["half", "whole"] as const).map((value) => ({
                      value,
                      label: t(`releases.${value}`),
                    }))}
                    onValueChange={(release) => onChange({ release: release as "half" | "whole" })}
                  />
                )}
              </Field>
            </>
          )}
          <Field
            id={idOf("leaveDays")}
            label={t("leaveDays")}
            hint={
              remainingLeaveDays === null
                ? t("leaveDaysHint")
                : t("leaveDaysKnown", {
                    days: new Intl.NumberFormat(locale).format(remainingLeaveDays),
                  })
            }
            error={errorOf("leaveDays")}
          >
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                inputMode="decimal"
                maxLength={5}
                value={state.leaveDays}
                disabled={pending}
                invalid={invalid}
                aria-describedby={describedBy}
                onChange={(event) => onChange({ leaveDays: event.target.value })}
              />
            )}
          </Field>
        </div>
        {input.kind === "employerNotice" ? (
          <NoticeResult
            input={input}
            employedSince={employedSince}
            reasonChosen={state.reasonCategory !== "" || state.situation === "pensioner"}
          />
        ) : null}
      </FormSection>
    </Card>
  );
}

function NoticeResult({
  input,
  employedSince,
  reasonChosen,
}: {
  input: EmployerNoticeInput;
  employedSince: string;
  /** Before that nobody can tell whether severance pay is due. */
  reasonChosen: boolean;
}) {
  const t = useTranslations("Termination.form");
  const locale = useLocale();
  if (
    !isDateValue(input.noticeFrom) ||
    !(input.noticeDays >= 1 && input.noticeDays <= MAX_NOTICE_DAYS)
  ) {
    return null;
  }
  const plan = noticePlan(input);
  const severance = severanceOf(input, employedSince);
  const day = (value: string) => formatDateLabel(value, locale);
  const rows: [string, ReactNode][] = [
    [t("resultLastDay"), day(plan.lastDay)],
    [
      t("resultWork"),
      input.release === "whole"
        ? t("resultNoWork")
        : t("resultWorkUntil", { date: day(plan.lastWorkingDay) }),
    ],
    [
      t("resultRelease"),
      t("resultReleaseFrom", { days: plan.releaseDays, date: day(plan.releasedFrom) }),
    ],
    ...(reasonChosen && employedSince
      ? ([
          [
            t("resultSeverance"),
            severance.reason
              ? t(`resultNone.${severance.reason}`)
              : t("resultMonths", { count: severance.months }),
          ],
        ] as [string, ReactNode][])
      : []),
  ];

  return (
    <section
      aria-label={t("result")}
      className="grid gap-3 rounded-[var(--radius-md)] border border-border bg-surface-inset p-4 text-sm"
    >
      <h4 className="font-semibold">{t("result")}</h4>
      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        {rows.map(([label, value]) => (
          <div key={label} className="grid sm:col-span-2 sm:grid-cols-subgrid">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="leading-6 text-muted-foreground">{t("resultHint")}</p>
    </section>
  );
}
