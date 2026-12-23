"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { getLastClientRateAction } from "@/app/admin/rates/client-billing-actions";
import { Button } from "@/src/components/ui/Button";
import { Field } from "@/src/components/ui/Field";
import { Input } from "@/src/components/ui/Input";
import { Select } from "@/src/components/ui/Select";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatRate } from "@/src/lib/formatting";
import type { SelectOption } from "@/src/lib/member-preferences";

type ClientRate = { hourlyRate: string; currencyCode: string };

/** The optional client rate while assigning. Submits `clientHourlyRate` and `clientCurrencyCode`. */
export function AssignmentClientRateFields({
  projectId,
  memberId,
  currencyOptions,
  errors,
}: {
  projectId: string;
  /** Empty until someone is picked. */
  memberId: string;
  currencyOptions: readonly SelectOption[];
  errors?: { hourlyRate?: string; currencyCode?: string };
}) {
  const t = useTranslations("ClientBilling.assign");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const [rate, setRate] = useState<ClientRate>({ hourlyRate: "", currencyCode: "EUR" });
  const [previous, setPrevious] = useState<{ memberId: string; rate: ClientRate } | null>(null);

  useEffect(() => {
    if (!memberId) return;
    let active = true;
    void getLastClientRateAction(memberId, projectId).then((last) => {
      if (active && last.status === "success") {
        setPrevious(last.data ? { memberId, rate: last.data } : null);
      }
    });
    return () => {
      active = false;
    };
  }, [memberId, projectId]);

  // The answer for the last person must not be offered for the next one while theirs loads.
  const offer = previous?.memberId === memberId ? previous.rate : null;

  return (
    <fieldset className="grid gap-3">
      <legend className="font-ui text-sm font-semibold text-foreground">{t("title")}</legend>
      <p className="text-xs leading-5 text-muted-foreground">{t("hint")}</p>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field label={t("rate")} error={errors?.hourlyRate}>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              name="clientHourlyRate"
              inputMode="decimal"
              autoComplete="off"
              value={rate.hourlyRate}
              aria-describedby={describedBy}
              invalid={invalid}
              onChange={(event) => setRate({ ...rate, hourlyRate: event.target.value })}
            />
          )}
        </Field>
        <Field label={t("currency")} error={errors?.currencyCode}>
          {({ id, describedBy, invalid }) => (
            <Select
              id={id}
              name="clientCurrencyCode"
              label={t("currency")}
              value={rate.currencyCode}
              aria-describedby={describedBy}
              invalid={invalid}
              labels={pickerLabels.combobox}
              options={currencyOptions}
              onValueChange={(currencyCode) => setRate({ ...rate, currencyCode })}
            />
          )}
        </Field>
      </div>
      {offer ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {t("previous", { rate: formatRate(offer.hourlyRate, offer.currencyCode, locale) })}
          <Button type="button" variant="link" onClick={() => setRate(offer)}>
            {t("usePrevious")}
          </Button>
        </p>
      ) : null}
    </fieldset>
  );
}
