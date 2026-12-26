"use client";

import { useTranslations } from "next-intl";

import { Card } from "../../ui/Card";
import { Checkbox } from "../../ui/Checkbox";
import { FormMessage } from "../../ui/FormMessage";
import { FormSection } from "../../ui/FormSection";
import type { SectionProps } from "./TerminationForm";

const BANS = ["pregnancy", "leave", "care", "reserve", "firstYear", "official"] as const;

/**
 * When the law forbids a notice. Which of these an employee is in is not asked for and not stored:
 * the admin only says that none applies.
 */
export function LawSection({ state, pending, idOf, errorOf, onChange }: SectionProps) {
  const t = useTranslations("Termination.form");
  const id = idOf("lawConfirmed");
  const error = errorOf("lawConfirmed");

  return (
    <Card>
      <FormSection title={t("law")}>
        <div className="grid gap-3 text-sm leading-6">
          <p>{t("lawIntro")}</p>
          <ul className="list-disc pl-5">
            {BANS.map((ban) => (
              <li key={ban}>{t(`lawItems.${ban}`)}</li>
            ))}
          </ul>
          <p className="text-muted-foreground">{t("lawPregnancy")}</p>
          <p className="text-muted-foreground">{t("lawScope")}</p>
        </div>
        <div className="grid gap-2">
          <div className="flex items-start gap-3">
            <Checkbox
              id={id}
              checked={state.lawConfirmed}
              disabled={pending}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${id}-error` : undefined}
              onCheckedChange={(next) => onChange({ lawConfirmed: next === true })}
            />
            <label htmlFor={id} className="text-sm leading-6 text-foreground">
              {t("lawConfirm")}
            </label>
          </div>
          {error ? (
            <FormMessage id={`${id}-error`} tone="error">
              {error}
            </FormMessage>
          ) : null}
        </div>
      </FormSection>
    </Card>
  );
}
