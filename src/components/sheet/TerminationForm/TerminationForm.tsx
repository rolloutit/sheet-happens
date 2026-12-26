"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState, type FormEvent } from "react";

import {
  contractFieldGroup,
  MAX_NOTICE_DAYS,
  MAX_REASON_LINES,
  type ContractFieldKey,
  type TerminationKind,
} from "@/src/lib/contracts";
import { formatMonthLabel } from "@/src/lib/formatting";
import type { ContractDetailsInput } from "@/src/server/contracts";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { FormSection } from "../../ui/FormSection";
import { ResultBanner } from "../../ui/ResultBanner";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { DetailField, useDetailProblem } from "../ContractDetailsDialog";
import { LawSection } from "./LawSection";
import { ReasonSection } from "./ReasonSection";
import {
  initialState,
  isMissing,
  problemsOf,
  toInput,
  type TerminationField,
  type TerminationState,
} from "./termination-state";
import type { TerminationFormProps } from "./TerminationForm.types";
import { TermsSection } from "./TermsSection";

const KINDS: TerminationKind[] = ["mutualTermination", "employerNotice"];

/** What each section needs of the form around it. */
export type SectionProps = {
  state: TerminationState;
  pending: boolean;
  idOf: (field: TerminationField) => string;
  errorOf: (field: TerminationField) => string | undefined;
  onChange: (change: Partial<TerminationState>) => void;
};

/**
 * Everything the paper that ends an employment depends on. What the company and the person are on
 * paper is kept for the next document; the rest is about this one alone.
 */
export function TerminationForm({
  details,
  initial,
  today,
  remainingLeaveDays = null,
  pending = false,
  error,
  onSubmit,
}: TerminationFormProps) {
  const t = useTranslations("Termination.form");
  const locale = useLocale();
  const formId = useId();
  const detailProblem = useDetailProblem();
  const [state, setState] = useState(() =>
    initialState(initial, today, details.details["employee.employmentStart"] ?? ""),
  );
  const [fields, setFields] = useState<ContractDetailsInput>(() =>
    Object.fromEntries(
      details.fields.map((key) => [key, details.details[key] ?? details.suggestions[key] ?? ""]),
    ),
  );
  const [showErrors, setShowErrors] = useState(false);

  const isNotice = state.kind === "employerNotice";
  const companyKeys = details.fields.filter((key) => contractFieldGroup(key) === "company");
  const employeeKeys = details.fields.filter((key) => contractFieldGroup(key) === "employee");
  // Decided once: filling in the last gap must not close the section under the cursor.
  const [companyOpen, setCompanyOpen] = useState(() =>
    companyKeys.some((key) => isMissing(key, fields) || details.suggestions[key]),
  );

  const problems = problemsOf(state, fields);
  const idOf = (field: TerminationField) => `${formId}-${field.replace(".", "-")}`;
  const errorOf = (field: TerminationField) => {
    const problem = problems.get(field);
    return showErrors && problem
      ? t(`problems.${problem}`, {
          max: problem === "reasonLines" ? MAX_REASON_LINES : MAX_NOTICE_DAYS,
        })
      : undefined;
  };
  const change = (next: Partial<TerminationState>) =>
    setState((before) => ({ ...before, ...next }));
  const section = { state, pending, idOf, errorOf, onChange: change };

  function submit(event: FormEvent) {
    event.preventDefault();
    const wrongDetail = [...employeeKeys, ...companyKeys].find((key) =>
      detailProblem(key, fields[key]),
    );
    const wrong = wrongDetail ?? problems.keys().next().value;
    if (wrong) {
      setShowErrors(true);
      if (companyKeys.some((key) => key === wrong)) setCompanyOpen(true);
      // After the section it is in has opened.
      setTimeout(() => document.getElementById(idOf(wrong))?.focus());
      return;
    }
    onSubmit({
      input: toInput(state, fields["employee.employmentStart"] ?? ""),
      fields,
      lawConfirmed: isNotice && state.lawConfirmed,
    });
  }

  const detailFields = (keys: ContractFieldKey[]) => (
    <div className="grid items-start gap-4 sm:grid-cols-2">
      {keys.map((key) => (
        <DetailField
          key={key}
          id={idOf(key)}
          field={key}
          value={fields[key] ?? ""}
          disabled={pending}
          error={showErrors ? (detailProblem(key, fields[key]) ?? errorOf(key)) : undefined}
          onChange={(value) => setFields((before) => ({ ...before, [key]: value }))}
        />
      ))}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate className="grid gap-6">
      <div className="grid justify-items-start gap-3">
        <SegmentedControl
          label={t("kind")}
          value={state.kind}
          className="max-sm:flex max-sm:flex-col max-sm:rounded-[var(--radius-lg)] max-sm:[&>button]:justify-center"
          items={KINDS.map((kind) => ({
            value: kind,
            label: t(`kinds.${kind}`),
            disabled: pending,
          }))}
          onValueChange={(kind) => change({ kind: kind as TerminationKind })}
        />
        <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
          {t(`kindHints.${state.kind}`)}
        </p>
      </div>

      {details.payslipMonth ? (
        <ResultBanner tone="info">
          {t("payslip", { month: formatMonthLabel(details.payslipMonth, locale) })}
        </ResultBanner>
      ) : null}

      <Card>
        <FormSection title={t("employee")} description={t("employeeHint")}>
          {detailFields(employeeKeys)}
        </FormSection>
      </Card>

      <Card>
        <details
          open={companyOpen}
          onToggle={(event) => setCompanyOpen(event.currentTarget.open)}
          className="grid gap-4"
        >
          <summary className="cursor-pointer rounded-[var(--radius-sm)] text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {t(companyKeys.some((key) => isMissing(key, fields)) ? "company" : "companyKnown")}
          </summary>
          <div className="mt-2 grid gap-4">
            <p className="text-sm leading-6 text-muted-foreground">{t("companyHint")}</p>
            {detailFields(companyKeys)}
          </div>
        </details>
      </Card>

      <TermsSection
        {...section}
        employedSince={fields["employee.employmentStart"] ?? ""}
        remainingLeaveDays={remainingLeaveDays}
      />
      {isNotice ? (
        <>
          <ReasonSection {...section} />
          <LawSection {...section} />
        </>
      ) : null}

      {error ? <ResultBanner tone="error">{error}</ResultBanner> : null}
      <div className="flex justify-end">
        <Button type="submit" loading={pending}>
          {t(initial ? "submitDraft" : "submit")}
        </Button>
      </div>
    </form>
  );
}
