"use client";

import { Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";

import {
  addProjectFeeAction,
  getProjectFeesAction,
  removeProjectFeeAction,
} from "@/app/admin/rates/client-billing-actions";
import type {
  ClientBillingActionState,
  ClientBillingReadState,
} from "@/app/admin/rates/client-billing-actions.types";
import { Button } from "@/src/components/ui/Button";
import { DatePicker } from "@/src/components/ui/DatePicker";
import { Field } from "@/src/components/ui/Field";
import { Input } from "@/src/components/ui/Input";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { Select } from "@/src/components/ui/Select";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatDateLabel, formatMoney } from "@/src/lib/formatting";
import type { SelectOption } from "@/src/lib/member-preferences";
import { isAmountInput, normalizeAmountInput } from "@/src/lib/rate-amount";
import type { ProjectFeeRow } from "@/src/server/client-billing";

/** The instalments of a fixed-fee project. Mount it with the project's id as its key. */
export function ProjectFeesPanel({
  projectId,
  fixedFee,
  readOnly = false,
  todayDate,
  currencyOptions,
}: {
  projectId: string;
  fixedFee: boolean;
  /** An archived project keeps its instalments on show, and none can change. */
  readOnly?: boolean;
  todayDate: string;
  currencyOptions: readonly SelectOption[];
}) {
  const t = useTranslations("ClientBilling.fees");
  const tDialog = useTranslations("ClientBilling.dialog");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const [fees, setFees] = useState<ClientBillingReadState<ProjectFeeRow[]> | null>(null);
  const [draft, setDraft] = useState({
    amount: "",
    currencyCode: "EUR",
    feeDate: todayDate,
    note: "",
  });
  const [errors, setErrors] = useState<{ amount?: string; feeDate?: string }>({});
  const [removing, setRemoving] = useState<ProjectFeeRow | null>(null);
  const [result, setResult] = useState<ClientBillingActionState | null>(null);
  const [pending, startTransition] = useTransition();

  const load = useCallback(() => getProjectFeesAction(projectId), [projectId]);

  useEffect(() => {
    let active = true;
    void load().then((next) => {
      if (active) setFees(next);
    });
    return () => {
      active = false;
    };
  }, [load]);

  function run(action: () => Promise<ClientBillingActionState>, onSuccess: () => void) {
    setResult(null);
    startTransition(async () => {
      const next = await action();
      setResult(next);
      if (next.status === "success") {
        onSuccess();
        setFees(await load());
      }
    });
  }

  function add() {
    const amount = normalizeAmountInput(draft.amount);
    const found = {
      amount: isAmountInput(amount) ? undefined : tDialog("amountInvalid"),
      feeDate: draft.feeDate ? undefined : tDialog("dateRequired"),
    };
    setErrors(found);
    if (found.amount || found.feeDate) return;
    run(
      () => addProjectFeeAction({ projectId, ...draft, amount }),
      () => setDraft({ ...draft, amount: "", note: "" }),
    );
  }

  const rows = fees?.status === "success" ? fees.data : [];
  // An hourly project has nothing to say here, unless it used to be a fixed-fee one.
  if (!fixedFee && rows.length === 0) return null;

  return (
    <section
      aria-label={t("title")}
      className="grid gap-4 rounded-[var(--radius-lg)] border border-border bg-background/45 p-4"
    >
      <div>
        <h3 className="font-ui text-sm font-semibold text-foreground">{t("title")}</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {fixedFee ? t("description") : t("hourlyLeftover")}
        </p>
      </div>
      {result ? <ResultBanner tone={result.status}>{result.message}</ResultBanner> : null}
      {fees === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("loading")}
        </p>
      ) : fees.status === "error" ? (
        <ResultBanner tone="error">{fees.message}</ResultBanner>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((fee) => {
            const amount = formatMoney(fee.amount, fee.currencyCode, locale);
            const date = formatDateLabel(fee.feeDate, locale);
            return (
              <li key={fee.id} className="grid gap-2 py-3 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
                    <span className="font-ui font-semibold text-foreground">{amount}</span>
                    <span className="text-muted-foreground">
                      {fee.note ? `${date}, ${fee.note}` : date}
                    </span>
                  </div>
                  {readOnly ? null : (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={t("removeFor", { date })}
                      disabled={pending}
                      onClick={() => setRemoving(fee)}
                    >
                      {t("remove")}
                    </Button>
                  )}
                </div>
                {removing?.id === fee.id ? (
                  <div
                    role="group"
                    aria-label={t("removeTitle")}
                    className="grid gap-3 rounded-[var(--radius-md)] border border-destructive/40 bg-destructive-soft p-3"
                  >
                    <p className="text-sm text-foreground">
                      <strong>{t("removeTitle")}</strong> {t("removeBody", { amount, date })}
                    </p>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() => setRemoving(null)}
                      >
                        {t("cancel")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        loading={pending}
                        onClick={() =>
                          run(
                            () => removeProjectFeeAction(fee.id),
                            () => setRemoving(null),
                          )
                        }
                      >
                        {t("removeConfirm")}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {fixedFee && !readOnly ? (
        <form
          className="grid gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <div className="grid items-start gap-3 sm:grid-cols-3">
            <Field label={t("amount")} error={errors.amount}>
              {({ id, describedBy, invalid }) => (
                <Input
                  id={id}
                  inputMode="decimal"
                  autoComplete="off"
                  value={draft.amount}
                  aria-describedby={describedBy}
                  invalid={invalid}
                  onChange={(event) => setDraft({ ...draft, amount: event.target.value })}
                />
              )}
            </Field>
            <Field label={t("currency")}>
              {({ id }) => (
                <Select
                  id={id}
                  label={t("currency")}
                  value={draft.currencyCode}
                  labels={pickerLabels.combobox}
                  options={currencyOptions}
                  onValueChange={(currencyCode) => setDraft({ ...draft, currencyCode })}
                />
              )}
            </Field>
            <Field label={t("date")} error={errors.feeDate}>
              {({ id, describedBy, invalid }) => (
                <DatePicker
                  id={id}
                  label={t("date")}
                  locale={locale}
                  value={draft.feeDate}
                  clearable={false}
                  aria-describedby={describedBy}
                  invalid={invalid}
                  labels={pickerLabels.date}
                  onValueChange={(feeDate) => setDraft({ ...draft, feeDate: feeDate ?? "" })}
                />
              )}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <Field label={t("note")}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.note}
                  maxLength={1000}
                  placeholder={t("notePlaceholder")}
                  onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                />
              )}
            </Field>
            <Button type="submit" variant="soft" icon={Plus} loading={pending && !removing}>
              {t("add")}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
