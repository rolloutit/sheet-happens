"use client";

import { ChevronRight } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { usePickerLabels } from "@/src/i18n/picker-labels";
import {
  CONTRACT_FIELD_GROUPS,
  contractField,
  contractFieldGroup,
  contractFieldLimit,
  isIdentifierKind,
  isValidIdentifier,
  maskIdentifier,
  STANDARD_TERM_KEYS,
  type ContractFieldKey,
} from "@/src/lib/contracts";
import { todayDateValue } from "@/src/lib/date-values";
import type { ContractDetailsForm, ContractDetailsInput } from "@/src/server/contracts";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { DatePicker } from "../../ui/DatePicker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/Dialog";
import { Field } from "../../ui/Field";
import { Input } from "../../ui/Input";
import { ResultBanner } from "../../ui/ResultBanner";
import { Select } from "../../ui/Select";
import { Skeleton } from "../../ui/Skeleton";
import { Textarea } from "../../ui/Textarea";
import type { ContractDetailsDialogProps } from "./ContractDetailsDialog.types";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Asks for what a document needs to know about its parties and, for an order, the project. */
export function ContractDetailsDialog(props: ContractDetailsDialogProps) {
  const t = useTranslations("Contracts.details");
  const { open, kind, mode, subject, state, pending = false, onOpenChange } = props;

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[calc(100dvh-2rem)] max-w-3xl overflow-y-auto"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{t(mode === "missing" ? "titleMissing" : "titleAll", { kind })}</DialogTitle>
          <DialogDescription>
            {mode === "missing"
              ? t("descriptionMissing", { kind })
              : t("descriptionAll", { kind, subject })}
          </DialogDescription>
        </DialogHeader>
        {state.status === "loading" ? (
          <div role="status" className="grid gap-3">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
            <Skeleton className="h-24" />
          </div>
        ) : state.status === "error" ? (
          <ResultBanner tone="error">{state.message}</ResultBanner>
        ) : (
          <DetailsForm {...props} form={state.form} pending={pending} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DetailsForm({
  form,
  mode,
  focusField,
  submitLabel,
  pending,
  error,
  onOpenChange,
  onSubmit,
}: ContractDetailsDialogProps & { form: ContractDetailsForm; pending: boolean }) {
  const t = useTranslations("Contracts");
  const formId = useId();
  // Our own company is always there to look at, folded up; the rest only when it is asked for.
  const keys = form.fields.filter(
    (key) => mode === "all" || form.missing.includes(key) || isCompanyField(key),
  );
  const [values, setValues] = useState<ContractDetailsInput>(() =>
    Object.fromEntries(keys.map((key) => [key, form.details[key] ?? form.suggestions[key] ?? ""])),
  );
  const [showErrors, setShowErrors] = useState(false);
  const detailProblem = useDetailProblem();
  const problemOf = (key: ContractFieldKey) => detailProblem(key, values[key]);
  const idOf = (key: ContractFieldKey) => `${formId}-${key.replace(".", "-")}`;
  const focusId = focusField && keys.includes(focusField) ? idOf(focusField) : null;

  useEffect(() => {
    if (focusId) reveal(focusId);
  }, [focusId]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const wrong = keys.find(problemOf);
    if (wrong) {
      setShowErrors(true);
      reveal(idOf(wrong));
      return;
    }
    // What was only shown is not sent back: somebody else may have changed it since.
    onSubmit(
      Object.fromEntries(
        keys
          .filter(
            (key) =>
              mode === "all" ||
              form.missing.includes(key) ||
              values[key] !== (form.details[key] ?? ""),
          )
          .map((key) => [key, values[key]]),
      ),
    );
  }

  function fieldsOf(own: ContractFieldKey[]) {
    return (
      <div className="grid items-start gap-4 sm:grid-cols-2">
        {own.map((key) => (
          <DetailField
            key={key}
            id={idOf(key)}
            field={key}
            value={values[key] ?? ""}
            disabled={pending}
            error={showErrors ? problemOf(key) : undefined}
            onChange={(value) => setValues((before) => ({ ...before, [key]: value }))}
          />
        ))}
      </div>
    );
  }

  const blanksIn = (own: ContractFieldKey[]) =>
    own.filter((key) => contractField(key).required && !values[key]?.trim()).length;

  return (
    <form onSubmit={submit} noValidate className="grid gap-6">
      {CONTRACT_FIELD_GROUPS.map((group) => {
        const all = keys.filter((key) => contractFieldGroup(key) === group);
        if (all.length === 0) return null;
        const title = t(`fields.groups.${group}`);

        if (group === "company") {
          return (
            <FoldedSection
              key={group}
              title={title}
              blanks={blanksIn(all)}
              note={t("details.fromSettings")}
              // With nothing else to ask for, a folded form would look empty.
              defaultOpen={all.length === keys.length}
            >
              <p className="text-sm leading-6 text-muted-foreground">{t("details.companyHint")}</p>
              {fieldsOf(all)}
            </FoldedSection>
          );
        }

        const headingId = `${formId}-${group}`;
        const own = all.filter((key) => !STANDARD_TERM_KEYS.includes(key));
        const standard = all.filter((key) => STANDARD_TERM_KEYS.includes(key));
        return (
          <section key={group} aria-labelledby={headingId} className="grid gap-4">
            <h3 id={headingId} className="font-ui text-sm font-semibold text-foreground">
              {title}
            </h3>
            {group === "contractor" && form.quickPartner ? (
              <p className="text-sm leading-6 text-muted-foreground">
                {t("details.fromQuick", { partner: form.quickPartner })}
              </p>
            ) : null}
            {own.length > 0 ? fieldsOf(own) : null}
            {standard.length > 0 ? (
              <FoldedSection
                title={t("details.standardTerms")}
                blanks={blanksIn(standard)}
                note={t("details.filledIn")}
              >
                {fieldsOf(standard)}
              </FoldedSection>
            ) : null}
          </section>
        );
      })}
      {error ? <ResultBanner tone="error">{error}</ResultBanner> : null}
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => onOpenChange(false)}
        >
          {t("details.cancel")}
        </Button>
        <Button type="submit" loading={pending}>
          {submitLabel ?? t("details.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

const isCompanyField = (key: ContractFieldKey) => contractFieldGroup(key) === "company";

/** Puts the caret in a field, also in one that is folded away. */
function reveal(id: string) {
  const control = document.getElementById(id);
  const folded = control?.closest("details");
  if (folded) folded.open = true;
  control?.focus();
}

/** What is filled in already: one line that says so, or how many of it are still blank. */
function FoldedSection({
  title,
  blanks,
  note,
  defaultOpen = false,
  children,
}: {
  title: string;
  blanks: number;
  note: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("Contracts.details");
  const headingId = useId();
  const [startsOpen] = useState(defaultOpen);

  return (
    <details
      // Never changes after the first render, so React leaves the opening to the browser.
      open={startsOpen}
      aria-labelledby={headingId}
      className="group min-w-0 rounded-[var(--radius-md)] border border-border"
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-md)] px-4 py-3 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
        />
        <h3 id={headingId} className="font-ui text-sm font-semibold text-foreground">
          {title}
        </h3>
        {blanks > 0 ? (
          <Badge tone="warning">{t("blanks", { count: blanks })}</Badge>
        ) : (
          <span className="text-sm text-muted-foreground">{note}</span>
        )}
      </summary>
      <div className="grid gap-4 px-4 pt-1 pb-4">{children}</div>
    </details>
  );
}

/** What is wrong with what was typed into a field. A blank one is fine: it is asked for again. */
export function useDetailProblem() {
  const t = useTranslations("Contracts.details");

  return (key: ContractFieldKey, typed: string | undefined) => {
    const { kind } = contractField(key);
    const value = typed?.trim();
    if (!value) return undefined;
    if (kind === "email") return EMAIL_PATTERN.test(value) ? undefined : t("emailInvalid");
    if (kind === "socialSecurityNumber" || kind === "taxIdentifier") {
      return isValidIdentifier(kind, value) ? undefined : t(`${kind}Invalid`);
    }
    return undefined;
  };
}

/** One detail with the control its kind needs. The form of a termination asks for some of them, too. */
export function DetailField({
  id,
  field,
  value,
  disabled,
  error,
  onChange,
}: {
  id: string;
  field: ContractFieldKey;
  value: string;
  disabled: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("Contracts");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const { kind, required } = contractField(field);
  const label = t(`fields.${field}`);
  const maxLength = contractFieldLimit(field);
  // Known already: not for everybody who can see the screen. One being typed has to be readable.
  const [masked, setMasked] = useState(value !== "");
  const hint =
    field === "project.clientName"
      ? t("fields.hints.clientName")
      : field === "company.handoverPlace"
        ? t("fields.hints.handoverPlace")
        : field === "employee.employmentStart"
          ? t("fields.hints.employmentStart")
          : kind === "list"
            ? t("fields.hints.list")
            : required
              ? undefined
              : t("fields.hints.optional");

  return (
    <Field
      id={id}
      label={label}
      hint={hint}
      error={error}
      // A Hungarian text always starts a row, so its English pair stands next to it.
      className={field.endsWith("Hu") ? "sm:col-start-1" : undefined}
    >
      {({ describedBy, invalid }) => {
        const shared = { id, disabled, invalid, "aria-describedby": describedBy };
        if (isIdentifierKind(kind) && masked) {
          return (
            <div className="flex items-center gap-2">
              <Input {...shared} readOnly value={maskIdentifier(value)} className="flex-1" />
              <Button
                type="button"
                variant="soft"
                aria-label={t("details.showFor", { field: label })}
                onClick={() => setMasked(false)}
              >
                {t("details.show")}
              </Button>
            </div>
          );
        }
        switch (kind) {
          case "date":
            return (
              <DatePicker
                {...shared}
                label={label}
                placeholder={t("details.choose")}
                locale={locale}
                value={value}
                // A birth date or an old contract is years away, too far for the month arrows.
                navigation="years"
                max={field === "employee.birthDate" ? todayDateValue() : undefined}
                labels={pickerLabels.date}
                onValueChange={(day) => onChange(day ?? "")}
              />
            );
          case "yesNo":
          case "language":
            return (
              <Select
                {...shared}
                label={label}
                value={value}
                placeholder={t("details.choose")}
                options={(kind === "yesNo"
                  ? (["yes", "no"] as const)
                  : (["hu", "en"] as const)
                ).map((option) => ({ value: option, label: t(`fields.values.${option}`) }))}
                onValueChange={onChange}
              />
            );
          case "paragraph":
          case "list":
            return (
              <Textarea
                {...shared}
                rows={4}
                // Grows with its text, so a prefilled list is readable without scrolling inside it.
                className="field-sizing-content max-h-64"
                maxLength={maxLength}
                value={value}
                onChange={(event) => onChange(event.target.value)}
              />
            );
          default:
            return (
              <Input
                {...shared}
                type={kind === "email" ? "email" : "text"}
                autoComplete="off"
                maxLength={maxLength}
                value={value}
                onChange={(event) => onChange(event.target.value)}
              />
            );
        }
      }}
    </Field>
  );
}
