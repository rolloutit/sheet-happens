"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useState, type FormEvent } from "react";

import { usePickerLabels } from "@/src/i18n/picker-labels";
import {
  ORDER_FIELD_KEYS,
  orderField,
  orderFieldGroup,
  orderFieldLimit,
  type OrderFieldKey,
} from "@/src/lib/contracts";
import type { OrderDetailsForm } from "@/src/server/contracts";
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
import type { OrderDetailsDialogProps } from "./OrderDetailsDialog.types";

const GROUPS = ["company", "contractor", "project"] as const;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Values = Partial<Record<OrderFieldKey, string>>;

/** Asks for what an order needs to know about the company, the contractor and the project. */
export function OrderDetailsDialog(props: OrderDetailsDialogProps) {
  const t = useTranslations("Contracts.details");
  const { open, mode, memberName, projectName, state, pending = false, onOpenChange } = props;

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[calc(100dvh-2rem)] max-w-3xl overflow-y-auto"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{t(mode === "missing" ? "titleMissing" : "titleAll")}</DialogTitle>
          <DialogDescription>
            {mode === "missing"
              ? t("descriptionMissing")
              : t("descriptionAll", { name: memberName, project: projectName })}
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
}: OrderDetailsDialogProps & { form: OrderDetailsForm; pending: boolean }) {
  const t = useTranslations("Contracts");
  const formId = useId();
  const keys = mode === "missing" ? form.missing : ORDER_FIELD_KEYS;
  const [values, setValues] = useState<Values>(() =>
    Object.fromEntries(keys.map((key) => [key, form.details[key] ?? form.suggestions[key] ?? ""])),
  );
  const [showErrors, setShowErrors] = useState(false);
  const idOf = (key: OrderFieldKey) => `${formId}-${key.replace(".", "-")}`;
  const focusId = focusField && keys.includes(focusField) ? idOf(focusField) : null;

  useEffect(() => {
    if (focusId) document.getElementById(focusId)?.focus();
  }, [focusId]);

  const invalid = (key: OrderFieldKey) =>
    orderField(key).kind === "email" &&
    Boolean(values[key]?.trim()) &&
    !EMAIL_PATTERN.test(values[key]!.trim());

  function submit(event: FormEvent) {
    event.preventDefault();
    const wrong = keys.find(invalid);
    if (wrong) {
      setShowErrors(true);
      document.getElementById(idOf(wrong))?.focus();
      return;
    }
    onSubmit(values);
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-6">
      {GROUPS.map((group) => {
        const own = keys.filter((key) => orderFieldGroup(key) === group);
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
                  error={showErrors && invalid(key) ? t("details.emailInvalid") : undefined}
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

function DetailField({
  id,
  field,
  value,
  disabled,
  error,
  onChange,
}: {
  id: string;
  field: OrderFieldKey;
  value: string;
  disabled: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("Contracts");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const { kind, required } = orderField(field);
  const label = t(`fields.${field}`);
  const maxLength = orderFieldLimit(field);
  const hint =
    field === "project.clientName"
      ? t("fields.hints.clientName")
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
        switch (kind) {
          case "date":
            return (
              <DatePicker
                {...shared}
                label={label}
                placeholder={t("details.choose")}
                locale={locale}
                value={value}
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
