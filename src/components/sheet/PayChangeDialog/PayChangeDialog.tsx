"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatDateLabel, formatList, formatRate } from "@/src/lib/formatting";
import type { SelectOption } from "@/src/lib/member-preferences";
import { isAmountInput, normalizeAmountInput } from "@/src/lib/rate-amount";
import { findNextPeriod, findPeriodOn } from "@/src/lib/rate-periods";
import type { PayChangeContext, PayChangeProject, PayPeriod } from "@/src/server/client-billing";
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
import type { PayChangeDialogProps } from "./PayChangeDialog.types";

const DEFAULT_SCOPE = "default";

/** What we pay and what the client pays, changed in one step: the two usually move together. */
export function PayChangeDialog({
  open,
  memberName,
  state,
  onOpenChange,
  onRetry,
  ...form
}: PayChangeDialogProps) {
  const t = useTranslations("ClientBilling.dialog");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{t("title", { name: memberName })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {state.status === "loading" ? (
          <div role="status" className="grid gap-3">
            <span className="sr-only">{t("loading")}</span>
            <Skeleton className="h-10" />
            <Skeleton className="h-32" />
            <Skeleton className="h-32" />
          </div>
        ) : null}
        {state.status === "error" ? (
          <div className="grid justify-items-start gap-3">
            <ResultBanner tone="error">{state.message}</ResultBanner>
            {onRetry ? (
              <Button type="button" variant="soft" onClick={onRetry}>
                {t("retry")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {state.status === "ready" ? (
          <PayChangeForm
            key={state.context.memberId}
            {...form}
            context={state.context}
            onCancel={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type RateDraft = { hourlyRate: string; validFrom: string | undefined; currencyCode: string };
type RateErrors = { hourlyRate?: string; validFrom?: string };

function PayChangeForm({
  context,
  currencyOptions,
  initialAssignmentId,
  pending = false,
  result,
  onSubmit,
  onCancel,
}: Pick<
  PayChangeDialogProps,
  "currencyOptions" | "initialAssignmentId" | "pending" | "result" | "onSubmit"
> & { context: PayChangeContext; onCancel: () => void }) {
  const t = useTranslations("ClientBilling.dialog");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const findProject = (scope: string) =>
    context.projects.find((project) => project.assignmentId === scope) ?? null;
  const [scope, setScope] = useState(
    initialAssignmentId && findProject(initialAssignmentId)
      ? initialAssignmentId
      : context.memberArchived
        ? context.projects[0].assignmentId
        : DEFAULT_SCOPE,
  );
  const project = findProject(scope);
  const [internal, setInternal] = useState(() => draftInternal(context, project));
  const [client, setClient] = useState(() => draftClient(context, project));
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{
    internal?: RateErrors;
    client?: RateErrors;
    form?: string;
  }>({});

  const hasInternal = !project || (context.memberProfile === "CONTRACTOR" && !project.archived);
  const hasClient = Boolean(project && !project.isInternal);
  const money = (rate: { hourlyRate: string; currencyCode: string }) =>
    formatRate(rate.hourlyRate, rate.currencyCode, locale);

  function changeScope(next: string) {
    const nextProject = findProject(next);
    setScope(next);
    // Typed amounts belong to the project they were typed for.
    setInternal(draftInternal(context, nextProject));
    setClient(draftClient(context, nextProject));
    setErrors({});
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const nextInternal = hasInternal ? readDraft(internal) : null;
    const nextClient = hasClient ? readDraft(client) : null;

    if (!nextInternal && !nextClient) {
      setErrors({ form: t("nothing") });
      return;
    }

    const found = { internal: validate(nextInternal), client: validate(nextClient) };
    setErrors(found);
    if (found.internal || found.client) return;

    onSubmit({
      memberId: context.memberId,
      projectAssignmentId: project?.assignmentId ?? null,
      internal: nextInternal,
      client: nextClient,
      note: note.trim() || null,
    });
  }

  function validate(draft: ReturnType<typeof readDraft>): RateErrors | undefined {
    if (!draft) return undefined;
    const hourlyRate = isAmountInput(draft.hourlyRate) ? undefined : t("amountInvalid");
    const validFrom = draft.validFrom ? undefined : t("dateRequired");
    return hourlyRate || validFrom ? { hourlyRate, validFrom } : undefined;
  }

  const internalPeriods = project ? project.overridePeriods : context.defaultPeriods;
  const internalOnDay = internal.validFrom
    ? findPeriodOn(internalPeriods, internal.validFrom)
    : null;
  const defaultOnDay =
    project && !internalOnDay && internal.validFrom
      ? findPeriodOn(context.defaultPeriods, internal.validFrom)
      : null;
  const clientOnDay =
    project && client.validFrom ? findPeriodOn(project.clientPeriods, client.validFrom) : null;
  const sectionError = (section: "internal" | "client") =>
    result?.status === "error" && result.section === section ? result.message : undefined;
  const generalError =
    errors.form ?? (result?.status === "error" && !result.section ? result.message : undefined);

  const planned = (periods: readonly PayPeriod[], from: string | undefined) => {
    const next = from ? findNextPeriod(periods, from) : null;
    return next ? (
      <p className="text-sm text-warning">
        {t("planned", { rate: money(next), date: formatDateLabel(next.validFrom, locale) })}
      </p>
    ) : null;
  };

  return (
    <form className="grid gap-5" noValidate onSubmit={submit}>
      <Field label={t("scope")}>
        {({ id }) => (
          <Select
            id={id}
            label={t("scope")}
            value={scope}
            onValueChange={changeScope}
            disabled={pending}
            labels={pickerLabels.combobox}
            options={[
              ...(context.memberArchived
                ? []
                : [{ value: DEFAULT_SCOPE, label: t("defaultRate") }]),
              ...context.projects.map((option) => ({
                value: option.assignmentId,
                label: option.projectName,
              })),
            ]}
          />
        )}
      </Field>

      <RateSection
        title={t("internalTitle")}
        hint={t("internalHint")}
        error={sectionError("internal")}
        unavailable={
          hasInternal ? null : project?.archived ? t("internalArchived") : t("internalEmployee")
        }
        draft={internal}
        errors={errors.internal}
        currencyOptions={currencyOptions}
        disabled={pending}
        onChange={setInternal}
      >
        <p className="text-sm text-muted-foreground">
          {internalOnDay
            ? t("current", { rate: money(internalOnDay) })
            : defaultOnDay
              ? t("currentDefault", { rate: money(defaultOnDay) })
              : t("currentNone")}
        </p>
        {planned(internalPeriods, internal.validFrom)}
        {project ? null : <AffectedProjects context={context} from={internal.validFrom} />}
      </RateSection>

      <RateSection
        title={t("clientTitle")}
        hint={t("clientHint")}
        error={sectionError("client")}
        unavailable={
          hasClient ? null : project ? t("clientInternalProject") : t("clientNeedsProject")
        }
        draft={client}
        errors={errors.client}
        currencyOptions={currencyOptions}
        disabled={pending}
        onChange={setClient}
      >
        <p className="text-sm text-muted-foreground">
          {clientOnDay ? t("current", { rate: money(clientOnDay) }) : t("currentNone")}
        </p>
        {project ? planned(project.clientPeriods, client.validFrom) : null}
        {project?.previousClientRate && project.clientPeriods.length === 0 ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            {t("previousOffer", { rate: money(project.previousClientRate) })}
            <Button
              type="button"
              variant="link"
              disabled={pending}
              onClick={() => setClient({ ...client, ...project.previousClientRate })}
            >
              {t("usePrevious")}
            </Button>
          </p>
        ) : null}
      </RateSection>

      <Field label={t("note")}>
        {({ id }) => (
          <Input
            id={id}
            value={note}
            maxLength={1000}
            disabled={pending}
            placeholder={t("notePlaceholder")}
            onChange={(event) => setNote(event.target.value)}
          />
        )}
      </Field>

      {generalError ? <ResultBanner tone="error">{generalError}</ResultBanner> : null}

      <DialogFooter>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button type="submit" loading={pending}>
          {t("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

function RateSection({
  title,
  hint,
  error,
  unavailable,
  draft,
  errors,
  currencyOptions,
  disabled,
  onChange,
  children,
}: {
  title: string;
  hint: string;
  error?: string;
  /** Why this rate cannot be changed here. Shown in place of the fields. */
  unavailable: string | null;
  draft: RateDraft;
  errors?: RateErrors;
  currencyOptions: readonly SelectOption[];
  disabled: boolean;
  onChange: (draft: RateDraft) => void;
  children: ReactNode;
}) {
  const t = useTranslations("ClientBilling.dialog");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="grid gap-3 rounded-[var(--radius-lg)] border border-border bg-background/45 p-4"
    >
      <div>
        <h3 id={headingId} className="font-ui text-sm font-semibold text-foreground">
          {title}
        </h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{unavailable ?? hint}</p>
      </div>
      {unavailable ? null : (
        <>
          <div className="grid items-start gap-3 sm:grid-cols-3">
            <Field label={t("newRate")} error={errors?.hourlyRate}>
              {({ id, describedBy, invalid }) => (
                <Input
                  id={id}
                  inputMode="decimal"
                  autoComplete="off"
                  value={draft.hourlyRate}
                  aria-describedby={describedBy}
                  invalid={invalid}
                  disabled={disabled}
                  onChange={(event) => onChange({ ...draft, hourlyRate: event.target.value })}
                />
              )}
            </Field>
            <Field label={t("currency")}>
              {({ id }) => (
                <Select
                  id={id}
                  label={t("currency")}
                  value={draft.currencyCode}
                  disabled={disabled}
                  labels={pickerLabels.combobox}
                  options={currencyOptions}
                  onValueChange={(currencyCode) => onChange({ ...draft, currencyCode })}
                />
              )}
            </Field>
            <Field label={t("from")} error={errors?.validFrom}>
              {({ id, describedBy, invalid }) => (
                <DatePicker
                  id={id}
                  label={t("from")}
                  locale={locale}
                  value={draft.validFrom ?? ""}
                  aria-describedby={describedBy}
                  invalid={invalid}
                  disabled={disabled}
                  clearable={false}
                  labels={pickerLabels.date}
                  onValueChange={(validFrom) => onChange({ ...draft, validFrom })}
                />
              )}
            </Field>
          </div>
          <div className="grid gap-1">{children}</div>
          {error ? <ResultBanner tone="error">{error}</ResultBanner> : null}
        </>
      )}
    </section>
  );
}

/** A default rate reaches every project without a rate of its own, which is easy to forget. */
function AffectedProjects({
  context,
  from,
}: {
  context: PayChangeContext;
  from: string | undefined;
}) {
  const t = useTranslations("ClientBilling.dialog");
  const locale = useLocale();
  if (!from || context.projects.length === 0) return null;

  const names = (projects: PayChangeProject[]) =>
    formatList(
      projects.map((project) => project.projectName),
      locale,
    );
  const own = context.projects.filter((project) => findPeriodOn(project.overridePeriods, from));
  const affected = context.projects.filter((project) => !own.includes(project));

  return (
    <>
      <p className="text-sm text-muted-foreground">
        {affected.length > 0 ? t("affects", { projects: names(affected) }) : t("affectsNone")}
      </p>
      {own.length > 0 && affected.length > 0 ? (
        <p className="text-sm text-muted-foreground">{t("unaffected", { projects: names(own) })}</p>
      ) : null}
    </>
  );
}

/** Changes are agreed for a month start; a rate nobody entered yet has to reach back instead. */
function draftInternal(context: PayChangeContext, project: PayChangeProject | null): RateDraft {
  const periods = project?.overridePeriods.length
    ? project.overridePeriods
    : context.defaultPeriods;
  return {
    hourlyRate: "",
    validFrom: periods.length > 0 ? firstOfNextMonth(context.today) : context.today,
    currencyCode: periods.at(-1)?.currencyCode ?? context.defaultCurrencyCode,
  };
}

function draftClient(context: PayChangeContext, project: PayChangeProject | null): RateDraft {
  const periods = project?.clientPeriods ?? [];
  return {
    hourlyRate: "",
    validFrom:
      project && periods.length === 0 ? project.assignedFrom : firstOfNextMonth(context.today),
    currencyCode:
      (periods.at(-1) ?? project?.previousClientRate)?.currencyCode ?? context.defaultCurrencyCode,
  };
}

function readDraft(draft: RateDraft) {
  const hourlyRate = normalizeAmountInput(draft.hourlyRate);
  return hourlyRate
    ? { hourlyRate, validFrom: draft.validFrom ?? "", currencyCode: draft.currencyCode }
    : null;
}

function firstOfNextMonth(day: string) {
  const [year, month] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}
