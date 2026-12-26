"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useState, type FormEvent } from "react";

import { usePickerLabels } from "@/src/i18n/picker-labels";
import {
  CONTRACT_FIELD_GROUPS,
  contractField,
  contractFieldGroup,
  contractFieldLimit,
  isIdentifierKind,
  isValidIdentifier,
  maskIdentifier,
  type ContractFieldKey,
} from "@/src/lib/contracts";
import { todayDateValue } from "@/src/lib/date-values";
import type { ContractDetailsForm, ContractDetailsInput } from "@/src/server/contracts";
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
  const keys = mode === "missing" ? form.missing : form.fields;
  const [values, setValues] = useState<ContractDetailsInput>(() =>
    Object.fromEntries(keys.map((key) => [key, form.details[key] ?? form.suggestions[key] ?? ""])),
  );
  const [showErrors, setShowErrors] = useState(false);
  const detailProblem = useDetailProblem();
  const problemOf = (key: ContractFieldKey) => detailProblem(key, values[key]);
  const idOf = (key: ContractFieldKey) => `${formId}-${key.replace(".", "-")}`;
  const focusId = focusField && keys.includes(focusField) ? idOf(focusField) : null;

  useEffect(() => {
    if (focusId) document.getElementById(focusId)?.focus();
  }, [focusId]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const wrong = keys.find(problemOf);
    if (wrong) {
      setShowErrors(true);
      document.getElementById(idOf(wrong))?.focus();
      return;
    }
    onSubmit(values);
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-6">
      {CONTRACT_FIELD_GROUPS.map((group) => {
        const own = keys.filter((key) => contractFieldGroup(key) === group);
        if (own.length === 0) return null;
        const headingId = `${formId}-${group}`;

        return (
          <section key={group} aria-labelledby={headingId} className="grid gap-4">
            <h3 id={headingId} className="font-ui text-sm font-semibold text-foreground">
              {t(`fields.groups.${group}`)}
            </h3>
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
