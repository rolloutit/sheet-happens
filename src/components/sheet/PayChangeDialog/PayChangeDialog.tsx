"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import { usePayLabel } from "@/src/i18n/pay-label";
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

/**
 * What we pay and what the client pays, changed in one step: the two usually move together. An
 * employee also has a monthly base salary, which their contract states.
 */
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

type AmountDraft = { amount: string; validFrom: string | undefined; currencyCode: string };
type AmountErrors = { amount?: string; validFrom?: string };

function PayChangeForm({
  context,
  currencyOptions,
  initialAssignmentId,
  initialSalaryFrom,
  pending = false,
  result,
  onSubmit,
  onCancel,
}: Pick<
  PayChangeDialogProps,
  | "currencyOptions"
  | "initialAssignmentId"
  | "initialSalaryFrom"
  | "pending"
  | "result"
  | "onSubmit"
> & { context: PayChangeContext; onCancel: () => void }) {
  const t = useTranslations("ClientBilling.dialog");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const payLabel = usePayLabel();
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
  const [salary, setSalary] = useState(() => draftSalary(context, initialSalaryFrom));
  const [previous, setPrevious] = useState(() => ({
    amount: "",
    validFrom: earlierStart(context, initialSalaryFrom),
  }));
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{
    internal?: AmountErrors;
    client?: AmountErrors;
    salary?: AmountErrors;
    previous?: AmountErrors;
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

    const nextPrevious = asksPrevious
      ? readDraft({ ...previous, currencyCode: salary.currencyCode })
      : null;
    // The earlier salary alone changes nothing, so the new one is asked for next to it.
    const nextSalary = context.salary && (readDraft(salary) ?? (nextPrevious && blank(salary)));

    if (!nextInternal && !nextClient && !nextSalary) {
      setErrors({ form: t("nothing") });
      return;
    }

    const found = {
      internal: validate(nextInternal),
      client: validate(nextClient),
      salary: validate(nextSalary),
      previous: validate(nextPrevious),
    };
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;

    onSubmit({
      memberId: context.memberId,
      projectAssignmentId: project?.assignmentId ?? null,
      internal: nextInternal && toRate(nextInternal),
      client: nextClient && toRate(nextClient),
      ...(nextSalary
        ? {
            salary: {
              ...nextSalary,
              previous: nextPrevious && {
                amount: nextPrevious.amount,
                validFrom: nextPrevious.validFrom,
              },
            },
          }
        : {}),
      note: note.trim() || null,
    });
  }

  function validate(draft: ReturnType<typeof readDraft>): AmountErrors | undefined {
    if (!draft) return undefined;
    const amount = isAmountInput(draft.amount) ? undefined : t("amountInvalid");
    const validFrom = draft.validFrom ? undefined : t("dateRequired");
    return amount || validFrom ? { amount, validFrom } : undefined;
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
  const salaryPeriods = context.salary?.periods ?? [];
  const salaryOnDay = salary.validFrom ? findPeriodOn(salaryPeriods, salary.validFrom) : null;
  const nextSalaryPeriod = salary.validFrom
    ? findNextPeriod(salaryPeriods, salary.validFrom)
    : null;
  const asksPrevious = Boolean(
    context.salary &&
    isFirstSalary(context.salary, salary.validFrom, initialSalaryFrom !== undefined),
  );
  const sectionError = (section: "internal" | "client" | "salary") =>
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
      {context.salary ? (
        <AmountSection
          title={t("salaryTitle")}
          hint={t("salaryHint")}
          amountLabel={t("newSalary")}
          error={sectionError("salary")}
          draft={salary}
          errors={errors.salary}
          currencyOptions={currencyOptions}
          disabled={pending}
          onChange={setSalary}
        >
          <p className="text-sm text-muted-foreground">
            {salaryOnDay
              ? t("currentSalary", { pay: payLabel("amendment", salaryOnDay) })
              : t("currentSalaryNone")}
          </p>
          {nextSalaryPeriod ? (
            <p className="text-sm text-warning">
              {t("plannedSalary", {
                pay: payLabel("amendment", nextSalaryPeriod),
                date: formatDateLabel(nextSalaryPeriod.validFrom, locale),
              })}
            </p>
          ) : null}
          {asksPrevious ? (
            <fieldset className="mt-2 grid gap-3 border-t border-border pt-3">
              <legend className="sr-only">{t("previousTitle")}</legend>
              <div>
                <p aria-hidden="true" className="font-ui text-sm font-semibold text-foreground">
                  {t("previousTitle")}
                </p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("previousHint")}</p>
              </div>
              <div className="grid items-start gap-3 sm:grid-cols-2">
                <AmountField
                  label={t("previousSalary")}
                  value={previous.amount}
                  error={errors.previous?.amount}
                  disabled={pending}
                  onChange={(amount) => setPrevious({ ...previous, amount })}
                />
                <DayField
                  label={t("previousFrom")}
                  value={previous.validFrom}
                  error={errors.previous?.validFrom}
                  disabled={pending}
                  onChange={(validFrom) => setPrevious({ ...previous, validFrom })}
                />
              </div>
            </fieldset>
          ) : null}
        </AmountSection>
      ) : null}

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

      <AmountSection
        title={t("internalTitle")}
        hint={t("internalHint")}
        amountLabel={t("newRate")}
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
      </AmountSection>

      <AmountSection
        title={t("clientTitle")}
        hint={t("clientHint")}
        amountLabel={t("newRate")}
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
              onClick={() => {
                const { hourlyRate, currencyCode } = project.previousClientRate!;
                setClient({ ...client, amount: hourlyRate, currencyCode });
              }}
            >
              {t("usePrevious")}
            </Button>
          </p>
        ) : null}
      </AmountSection>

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

function AmountSection({
  title,
  hint,
  amountLabel,
  error,
  unavailable = null,
  draft,
  errors,
  currencyOptions,
  disabled,
  onChange,
  children,
}: {
  title: string;
  hint: string;
  amountLabel: string;
  error?: string;
  /** Why this amount cannot be changed here. Shown in place of the fields. */
  unavailable?: string | null;
  draft: AmountDraft;
  errors?: AmountErrors;
  currencyOptions: readonly SelectOption[];
  disabled: boolean;
  onChange: (draft: AmountDraft) => void;
  children: ReactNode;
}) {
  const t = useTranslations("ClientBilling.dialog");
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
            <AmountField
              label={amountLabel}
              value={draft.amount}
              error={errors?.amount}
              disabled={disabled}
              onChange={(amount) => onChange({ ...draft, amount })}
            />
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
            <DayField
              label={t("from")}
              value={draft.validFrom}
              error={errors?.validFrom}
              disabled={disabled}
              onChange={(validFrom) => onChange({ ...draft, validFrom })}
            />
          </div>
          <div className="grid gap-1">{children}</div>
          {error ? <ResultBanner tone="error">{error}</ResultBanner> : null}
        </>
      )}
    </section>
  );
}

type EntryProps<Value> = {
  label: string;
  value: Value;
  error?: string;
  disabled: boolean;
  onChange: (value: Value) => void;
};

function AmountField({ label, value, error, disabled, onChange }: EntryProps<string>) {
  return (
    <Field label={label} error={error}>
      {({ id, describedBy, invalid }) => (
        <Input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          value={value}
          aria-describedby={describedBy}
          invalid={invalid}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

function DayField({ label, value, error, disabled, onChange }: EntryProps<string | undefined>) {
  const locale = useLocale();
  const pickerLabels = usePickerLabels();

  return (
    <Field label={label} error={error}>
      {({ id, describedBy, invalid }) => (
        <DatePicker
          id={id}
          label={label}
          locale={locale}
          value={value ?? ""}
          aria-describedby={describedBy}
          invalid={invalid}
          disabled={disabled}
          clearable={false}
          labels={pickerLabels.date}
          onValueChange={onChange}
        />
      )}
    </Field>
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
function draftInternal(context: PayChangeContext, project: PayChangeProject | null): AmountDraft {
  const periods = project?.overridePeriods.length
    ? project.overridePeriods
    : context.defaultPeriods;
  return {
    amount: "",
    validFrom: periods.length > 0 ? firstOfNextMonth(context.today) : context.today,
    currencyCode: periods.at(-1)?.currencyCode ?? context.defaultCurrencyCode,
  };
}

function draftClient(context: PayChangeContext, project: PayChangeProject | null): AmountDraft {
  const periods = project?.clientPeriods ?? [];
  return {
    amount: "",
    validFrom:
      project && periods.length === 0 ? project.assignedFrom : firstOfNextMonth(context.today),
    currencyCode:
      (periods.at(-1) ?? project?.previousClientRate)?.currencyCode ?? context.defaultCurrencyCode,
  };
}

/** An employee's contract is in forints until somebody says otherwise. */
function draftSalary(context: PayChangeContext, from: string | undefined): AmountDraft {
  const periods = context.salary?.periods ?? [];
  const start = periods.find((period) => period.validFrom === from);
  return {
    amount: start?.amount ?? "",
    validFrom: start?.validFrom ?? firstOfNextMonth(context.today),
    currencyCode: (start ?? periods.at(-1))?.currencyCode ?? "HUF",
  };
}

/**
 * Nothing is known from before that day, although the person already worked here. Whoever opened the
 * dialog to give the earlier salary is asked in any case: the first known schedule can be a later one.
 */
function isFirstSalary(
  { periods, employedSince }: NonNullable<PayChangeContext["salary"]>,
  day: string | undefined,
  asked: boolean,
) {
  return (
    day !== undefined &&
    !periods.some((period) => period.validFrom < day) &&
    (asked || employedSince === null || employedSince < day)
  );
}

/** When the earlier salary probably started: with the employment, if that is before the known one. */
function earlierStart({ salary }: PayChangeContext, knownFrom: string | undefined) {
  const since = salary?.employedSince ?? undefined;
  return since && knownFrom && since >= knownFrom ? undefined : since;
}

const blank = (draft: AmountDraft) => ({ ...draft, validFrom: draft.validFrom ?? "" });

function readDraft(draft: AmountDraft) {
  const amount = normalizeAmountInput(draft.amount);
  return amount ? { ...blank(draft), amount } : null;
}

function toRate({ amount, validFrom, currencyCode }: ReturnType<typeof blank>) {
  return { hourlyRate: amount, validFrom, currencyCode };
}

function firstOfNextMonth(day: string) {
  const [year, month] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}
