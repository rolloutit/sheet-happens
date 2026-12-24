"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import { Button } from "@/src/components/ui/Button";
import { Field } from "@/src/components/ui/Field";
import { Input } from "@/src/components/ui/Input";
import { MonthPicker } from "@/src/components/ui/MonthPicker";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatMonthLabel, formatPercent } from "@/src/lib/formatting";
import { normalizeAmountInput } from "@/src/lib/rate-amount";
import type { EmployerContribution, MarginReport } from "@/src/server/margin";
import {
  removeEmployerContributionAction,
  saveExchangeRatesAction,
  setEmployerContributionAction,
} from "./actions";
import type { MarginActionState } from "./actions.types";

type MarginSettingsProps = {
  /** Oldest first. */
  contributions: readonly EmployerContribution[];
  /** The ones the period needs. */
  exchangeRates: MarginReport["exchangeRates"];
  defaultMonth: string;
};

/** The two things the margin needs that nothing else in the app knows. */
export function MarginSettings({
  contributions,
  exchangeRates,
  defaultMonth,
}: MarginSettingsProps) {
  const t = useTranslations("MarginReport.settings");

  return (
    <section
      id="margin-settings"
      aria-labelledby="margin-settings-title"
      className="grid scroll-mt-24 gap-4 rounded-[var(--radius-lg)] border border-border bg-card p-4 shadow-soft"
    >
      <div>
        <h2
          id="margin-settings-title"
          className="font-display text-lg font-semibold text-foreground"
        >
          {t("title")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("description")}</p>
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Contributions contributions={contributions} defaultMonth={defaultMonth} />
        <ExchangeRates rates={exchangeRates} />
      </div>
    </section>
  );
}

function Contributions({
  contributions,
  defaultMonth,
}: Pick<MarginSettingsProps, "contributions" | "defaultMonth">) {
  const t = useTranslations("MarginReport.settings.contribution");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const { result, pending, run } = useMarginAction();
  const [month, setMonth] = useState(defaultMonth);
  const [percent, setPercent] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  function save() {
    const value = normalizeAmountInput(percent);
    const valid = /^\d{1,3}(\.\d{1,2})?$/.test(value) && Number(value) <= 100;
    setInvalid(!valid);
    if (valid) {
      run(
        () => setEmployerContributionAction({ month, percent: value }),
        () => setPercent(""),
      );
    }
  }

  return (
    <section aria-label={t("title")} className="grid gap-3">
      <Heading title={t("title")} description={t("description")} />
      {result ? <ResultBanner tone={result.status}>{result.message}</ResultBanner> : null}
      {contributions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y divide-border">
          {[...contributions].reverse().map((contribution) => {
            const label = formatMonthLabel(`${contribution.month}-01`, locale);
            return (
              <li key={contribution.id} className="grid gap-2 py-2 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{t("from", { month: label })}</span>
                  <span className="ml-auto font-semibold tabular-nums text-foreground">
                    {formatPercent(Number(contribution.percent) / 100, locale, 2)}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={t("removeFor", { month: label })}
                    disabled={pending}
                    onClick={() => setRemoving(contribution.id)}
                  >
                    {t("remove")}
                  </Button>
                </div>
                {removing === contribution.id ? (
                  <div
                    role="group"
                    aria-label={t("removeFor", { month: label })}
                    className="grid gap-3 rounded-[var(--radius-md)] border border-destructive/40 bg-destructive-soft p-3"
                  >
                    <p className="text-foreground">{t("removeQuestion", { month: label })}</p>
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
                            () => removeEmployerContributionAction(contribution.id),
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
      <form
        noValidate
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <Field label={t("month")}>
            {({ id }) => (
              <MonthPicker
                id={id}
                label={t("month")}
                locale={locale}
                value={month}
                clearable={false}
                labels={pickerLabels.month}
                onValueChange={(value) => setMonth(value ?? defaultMonth)}
              />
            )}
          </Field>
          <Field label={t("percent")} error={invalid ? t("invalid") : undefined}>
            {({ id, describedBy, invalid: marked }) => (
              <Input
                id={id}
                inputMode="decimal"
                autoComplete="off"
                value={percent}
                aria-describedby={describedBy}
                invalid={marked}
                onChange={(event) => setPercent(event.target.value)}
              />
            )}
          </Field>
        </div>
        <Button type="submit" variant="soft" loading={pending} className="justify-self-start">
          {t("add")}
        </Button>
      </form>
    </section>
  );
}

function ExchangeRates({ rates }: { rates: MarginSettingsProps["exchangeRates"] }) {
  const t = useTranslations("MarginReport.settings.exchange");
  const locale = useLocale();
  const { result, pending, run } = useMarginAction();
  /** Only what was typed: saving the rest too would undo what another admin saved in the meantime. */
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<readonly string[]>([]);

  function save() {
    const inputs = rates.flatMap((rate) => {
      const typed = edits[keyOf(rate)];
      if (typed === undefined) return [];
      const { month, currencyCode } = rate;
      return [{ month, currencyCode, hufRate: normalizeAmountInput(typed) }];
    });
    const wrong = inputs
      .filter(
        ({ hufRate }) =>
          hufRate !== "" && !(/^\d{1,8}(\.\d{1,4})?$/.test(hufRate) && Number(hufRate) > 0),
      )
      .map(keyOf);
    setInvalid(wrong);
    if (wrong.length === 0) {
      run(
        () => saveExchangeRatesAction(inputs),
        () => setEdits({}),
      );
    }
  }

  return (
    <section aria-label={t("title")} className="grid gap-3">
      <Heading title={t("title")} description={t("description")} />
      {result ? <ResultBanner tone={result.status}>{result.message}</ResultBanner> : null}
      {rates.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <form
          noValidate
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <div className="grid items-start gap-3 sm:grid-cols-2">
            {rates.map((rate) => {
              const key = keyOf(rate);
              const month = formatMonthLabel(`${rate.month}-01`, locale);
              return (
                <Field
                  key={key}
                  label={t("rate", { currency: rate.currencyCode, month })}
                  error={invalid.includes(key) ? t("invalid") : undefined}
                >
                  {({ id, describedBy, invalid: marked }) => (
                    <Input
                      id={id}
                      inputMode="decimal"
                      autoComplete="off"
                      value={edits[key] ?? rate.hufRate ?? ""}
                      aria-describedby={describedBy}
                      invalid={marked}
                      onChange={(event) => setEdits({ ...edits, [key]: event.target.value })}
                    />
                  )}
                </Field>
              );
            })}
          </div>
          <Button type="submit" variant="soft" loading={pending} className="justify-self-start">
            {t("save")}
          </Button>
        </form>
      )}
    </section>
  );
}

function Heading({ title, description }: { title: string; description: string }) {
  return (
    <div>
      <h3 className="font-ui text-sm font-semibold text-foreground">{title}</h3>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>
    </div>
  );
}

function useMarginAction() {
  const [result, setResult] = useState<MarginActionState | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<MarginActionState>, onSuccess?: () => void) {
    setResult(null);
    startTransition(async () => {
      const next = await action();
      setResult(next);
      if (next.status === "success") onSuccess?.();
    });
  }
  return { result, pending, run };
}

const keyOf = (rate: { month: string; currencyCode: string }) =>
  `${rate.month}:${rate.currencyCode}`;
