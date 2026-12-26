"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState, type FormEvent } from "react";

import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatMonthLabel } from "@/src/lib/formatting";
import { isAmountInput, normalizeAmountInput } from "@/src/lib/rate-amount";
import type { PayslipSalary, SalaryProposal } from "@/src/server/salaries/payslip-salaries";
import { Button } from "../../ui/Button";
import { Checkbox } from "../../ui/Checkbox";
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
import { Skeleton } from "../../ui/Skeleton";
import type { SalaryProposalsDialogProps } from "./SalaryProposalsDialog.types";

/**
 * The first base salary of everybody who has none, filled in from their latest payslip. An admin
 * corrects what is wrong and saves the ticked ones in one step; until then nothing is recorded.
 */
export function SalaryProposalsDialog({
  open,
  state,
  onOpenChange,
  onRetry,
  ...form
}: SalaryProposalsDialogProps) {
  const t = useTranslations("ClientBilling.payslipSalaries");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[calc(100dvh-2rem)] max-w-3xl overflow-y-auto"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {state.status === "loading" ? (
          <div role="status" className="grid gap-3">
            <p className="text-sm text-muted-foreground">{t("loading")}</p>
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
        ) : null}
        {state.status === "error" ? (
          <div className="grid justify-items-start gap-3">
            <ResultBanner tone="error">{state.message}</ResultBanner>
            <Button type="button" variant="soft" onClick={onRetry}>
              {t("retry")}
            </Button>
          </div>
        ) : null}
        {state.status === "ready" ? (
          <ProposalsForm
            {...form}
            proposals={state.proposals}
            onCancel={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type Found = Extract<SalaryProposal, { status: "found" }>;
type Draft = { chosen: boolean; amount: string; validFrom: string };

function ProposalsForm({
  proposals,
  pending = false,
  error,
  onSave,
  onCancel,
}: Pick<SalaryProposalsDialogProps, "pending" | "error" | "onSave"> & {
  proposals: SalaryProposal[];
  onCancel: () => void;
}) {
  const t = useTranslations("ClientBilling.payslipSalaries");
  const locale = useLocale();
  const found = proposals.filter((proposal): proposal is Found => proposal.status === "found");
  const notFound = proposals.filter((proposal) => proposal.status !== "found");
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(
      found.map(({ memberId, salary }) => [
        memberId,
        {
          chosen: !salary.isUnpaid,
          amount: grouped(salary.amount),
          validFrom: salary.validFrom,
        },
      ]),
    ),
  );
  const [showsErrors, setShowsErrors] = useState(false);

  const chosen = found.filter(({ memberId }) => drafts[memberId]!.chosen);
  const isInvalid = ({ amount }: Draft) => !isAmountInput(normalizeAmountInput(amount));

  function submit(event: FormEvent) {
    event.preventDefault();
    const wrong = chosen.some(({ memberId }) => isInvalid(drafts[memberId]!));
    setShowsErrors(wrong);
    if (wrong || chosen.length === 0) return;
    onSave(
      chosen.map(({ memberId }) => {
        const { amount, validFrom } = drafts[memberId]!;
        return { memberId, validFrom, amount: normalizeAmountInput(amount) };
      }),
    );
  }

  return (
    <form noValidate className="grid gap-5" onSubmit={submit}>
      {proposals.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : null}
      {found.length > 0 ? (
        <ul className="grid gap-3">
          {found.map(({ memberId, memberName, salary }) => {
            const draft = drafts[memberId]!;
            return (
              <ProposalRow
                key={memberId}
                memberName={memberName}
                salary={salary}
                draft={draft}
                disabled={pending}
                invalid={showsErrors && draft.chosen && isInvalid(draft)}
                onChange={(change) =>
                  setDrafts((current) => ({
                    ...current,
                    [memberId]: { ...current[memberId]!, ...change },
                  }))
                }
              />
            );
          })}
        </ul>
      ) : null}
      {notFound.length > 0 ? (
        <section className="grid gap-2 border-t border-border pt-4">
          <h3 className="font-ui text-sm font-semibold text-foreground">{t("notFoundTitle")}</h3>
          <p className="text-sm text-muted-foreground">{t("notFoundHint")}</p>
          <ul className="grid gap-1 text-sm">
            {notFound.map(({ memberId, memberName, status, month }) => (
              <li key={memberId}>
                <span className="font-semibold text-foreground">{memberName}</span>
                <span className="text-muted-foreground">
                  {": "}
                  {status === "unreadable" && month
                    ? t("unreadable", { month: formatMonthLabel(`${month}-01`, locale) })
                    : t("noPayslip")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {error ? <ResultBanner tone="error">{error}</ResultBanner> : null}
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
          {t("cancel")}
        </Button>
        {found.length > 0 ? (
          <Button type="submit" loading={pending} disabled={chosen.length === 0}>
            {t("save", { count: chosen.length })}
          </Button>
        ) : null}
      </DialogFooter>
    </form>
  );
}

function ProposalRow({
  memberName,
  salary,
  draft,
  invalid,
  disabled,
  onChange,
}: {
  memberName: string;
  salary: PayslipSalary;
  draft: Draft;
  invalid: boolean;
  disabled: boolean;
  onChange: (change: Partial<Draft>) => void;
}) {
  const t = useTranslations("ClientBilling.payslipSalaries");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const checkboxId = useId();
  const isOff = disabled || !draft.chosen;

  return (
    <li>
      <div
        role="group"
        aria-label={memberName}
        className="grid gap-3 rounded-[var(--radius-md)] border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_13rem_11rem]"
      >
        <div className="grid content-start gap-1">
          <div className="flex items-start gap-2">
            <Checkbox
              id={checkboxId}
              checked={draft.chosen}
              disabled={disabled}
              className="mt-0.5"
              onCheckedChange={(checked) => onChange({ chosen: checked === true })}
            />
            <label
              htmlFor={checkboxId}
              className="font-ui text-sm font-semibold leading-5 text-foreground"
            >
              {memberName}
            </label>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("source", { month: formatMonthLabel(`${salary.month}-01`, locale) })}
          </p>
          <p className="text-xs leading-5 text-muted-foreground">{t(`basis.${salary.basis}`)}</p>
          {salary.isUnpaid ? <p className="text-xs leading-5 text-warning">{t("unpaid")}</p> : null}
        </div>
        <Field
          label={t("amount", { currency: salary.currencyCode })}
          error={invalid ? t("amountInvalid") : undefined}
          className="content-start"
        >
          {({ id, describedBy, invalid: isWrong }) => (
            <Input
              id={id}
              inputMode="decimal"
              autoComplete="off"
              value={draft.amount}
              aria-describedby={describedBy}
              invalid={isWrong}
              disabled={isOff}
              onChange={(event) => onChange({ amount: event.target.value })}
            />
          )}
        </Field>
        <Field label={t("from")} className="content-start">
          {({ id }) => (
            <DatePicker
              id={id}
              label={t("from")}
              locale={locale}
              value={draft.validFrom}
              disabled={isOff}
              clearable={false}
              navigation="years"
              labels={pickerLabels.date}
              onValueChange={(validFrom) => validFrom && onChange({ validFrom })}
            />
          )}
        </Field>
      </div>
    </li>
  );
}

/** `654321.00` as `654 321`, which the amount fields of the app take back in either language. */
function grouped(amount: string) {
  const [whole, cents] = amount.split(".") as [string, string?];
  const spaced = whole.replace(/\B(?=(\d{3})+$)/g, " ");
  return cents && cents !== "00" ? `${spaced}.${cents}` : spaced;
}
