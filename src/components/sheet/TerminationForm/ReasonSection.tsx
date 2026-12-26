"use client";

import { useTranslations } from "next-intl";

import {
  EMPLOYEE_SITUATIONS,
  MAX_REASON_LENGTH,
  needsGraveConduct,
  needsOtherJob,
  REASON_CATEGORIES,
  reasonHints,
  type EmployeeSituation,
  type ReasonCategory,
} from "@/src/lib/contracts";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { FormSection } from "../../ui/FormSection";
import { ResultBanner } from "../../ui/ResultBanner";
import { Select } from "../../ui/Select";
import { Textarea } from "../../ui/Textarea";
import type { SectionProps } from "./TerminationForm";

/** Why the employer gives notice: the part a lawsuit is about. */
export function ReasonSection({ state, pending, idOf, errorOf, onChange }: SectionProps) {
  const t = useTranslations("Termination.form");
  const { situation, reasonCategory, reason } = state;
  const chosen = reasonCategory ? { situation, reasonCategory, reason } : null;
  const hints = chosen ? reasonHints(chosen) : [];

  return (
    <Card>
      <FormSection title={t("reason")} description={t("reasonIntro")}>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field
            id={idOf("reasonCategory")}
            label={t("reasonCategory")}
            error={errorOf("reasonCategory")}
          >
            {(field) => (
              <Select
                id={field.id}
                label={t("reasonCategory")}
                value={reasonCategory}
                placeholder="–"
                disabled={pending}
                invalid={field.invalid}
                aria-describedby={field.describedBy}
                options={REASON_CATEGORIES.map((value) => ({
                  value,
                  label: t(`reasonCategories.${value}`),
                }))}
                onValueChange={(value) => onChange({ reasonCategory: value as ReasonCategory })}
              />
            )}
          </Field>
          <Field label={t("situation")} hint={t("situationHint")}>
            {(field) => (
              <Select
                id={field.id}
                label={t("situation")}
                value={situation}
                disabled={pending}
                aria-describedby={field.describedBy}
                options={EMPLOYEE_SITUATIONS.map((value) => ({
                  value,
                  label: t(`situations.${value}`),
                }))}
                onValueChange={(value) => onChange({ situation: value as EmployeeSituation })}
              />
            )}
          </Field>
          {chosen && needsOtherJob(chosen) ? (
            <Field
              id={idOf("otherJob")}
              label={t("otherJob")}
              hint={t("otherJobHint")}
              error={errorOf("otherJob")}
            >
              {(field) => (
                <Select
                  id={field.id}
                  label={t("otherJob")}
                  value={state.otherJob}
                  placeholder="–"
                  disabled={pending}
                  invalid={field.invalid}
                  aria-describedby={field.describedBy}
                  options={(["none", "declined"] as const).map((value) => ({
                    value,
                    label: t(`otherJobs.${value}`),
                  }))}
                  onValueChange={(value) => onChange({ otherJob: value as "none" | "declined" })}
                />
              )}
            </Field>
          ) : null}
        </div>
        {chosen && needsGraveConduct(chosen) ? (
          <ResultBanner tone="warning">{t("grave")}</ResultBanner>
        ) : null}
        {reasonCategory ? (
          <div className="grid gap-2 text-sm leading-6 text-muted-foreground">
            <p>{t(`guides.${reasonCategory}`)}</p>
            <details>
              <summary className="w-fit cursor-pointer rounded-[var(--radius-sm)] font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {t("example")}
              </summary>
              <p className="mt-1">{t("exampleHint")}</p>
              <blockquote className="mt-2 border-l-2 border-border-strong pl-3">
                {t(`examples.${reasonCategory}`)}
              </blockquote>
            </details>
          </div>
        ) : null}
        <Field
          id={idOf("reason")}
          label={t("reasonText")}
          hint={situation === "pensioner" ? t("reasonOptional") : t("reasonHint")}
          error={errorOf("reason")}
        >
          {(field) => (
            <Textarea
              id={field.id}
              rows={10}
              maxLength={MAX_REASON_LENGTH}
              value={reason}
              disabled={pending}
              invalid={field.invalid}
              aria-describedby={field.describedBy}
              onChange={(event) => onChange({ reason: event.target.value })}
            />
          )}
        </Field>
        <div role="status">
          {hints.length > 0 ? (
            <ResultBanner tone="warning">
              <p className="font-medium">{t("hints.title")}</p>
              <ul className="mt-1 list-disc pl-5">
                {hints.map((hint) => (
                  <li key={hint}>{t(`hints.${hint}`)}</li>
                ))}
              </ul>
            </ResultBanner>
          ) : null}
        </div>
      </FormSection>
    </Card>
  );
}
