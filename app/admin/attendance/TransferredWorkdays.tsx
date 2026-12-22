"use client";

import { ArrowRight, Plus, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";

import { notify } from "@/src/components/sheet/Toast";
import { Button } from "@/src/components/ui/Button";
import { DatePicker } from "@/src/components/ui/DatePicker";
import { Field } from "@/src/components/ui/Field";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatDateLabel } from "@/src/lib/formatting";
import type { TransferredDay } from "@/src/lib/work-schedules";

import {
  addTransferredWorkdayAction,
  removeTransferredWorkdayAction,
  type TransferredWorkdayResult,
} from "./actions";

/** The year's Saturdays worked in exchange for a weekday off, with a form to add a pair. */
export function TransferredWorkdays({ year, days }: { year: number; days: TransferredDay[] }) {
  const t = useTranslations("Attendance.transferred");
  const locale = useLocale();
  const router = useRouter();
  const pickerLabels = usePickerLabels();
  const [workedDate, setWorkedDate] = useState("");
  const [restDate, setRestDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const day = (date: string) => formatDateLabel(date, locale, { style: "full" });

  function run(action: () => Promise<TransferredWorkdayResult>, done: string, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.status === "error") {
        setError(t(`errors.${result.code}`));
        return;
      }
      after?.();
      notify("success", done);
      router.refresh();
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run(
      () => addTransferredWorkdayAction({ workedDate, restDate }),
      t("added"),
      () => {
        setWorkedDate("");
        setRestDate("");
      },
    );
  }

  return (
    <section aria-labelledby="transferred-workdays" className="grid gap-3">
      <div>
        <h2 id="transferred-workdays" className="font-ui text-base font-semibold text-foreground">
          {t("title", { year })}
        </h2>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{t("description")}</p>
      </div>

      {days.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty", { year })}</p>
      ) : (
        <ul className="grid divide-y divide-border rounded-[var(--radius-lg)] border border-border bg-card">
          {days.map((pair) => (
            <li
              key={pair.workedDate}
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm"
            >
              <span>{t("rest", { date: day(pair.restDate) })}</span>
              <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="font-medium">{t("worked", { date: day(pair.workedDate) })}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                icon={Trash2}
                className="ml-auto"
                disabled={isPending}
                aria-label={t("remove", { date: day(pair.workedDate) })}
                onClick={() =>
                  run(
                    () => removeTransferredWorkdayAction({ workedDate: pair.workedDate }),
                    t("removed"),
                  )
                }
              />
            </li>
          ))}
        </ul>
      )}

      <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
        <Field label={t("restLabel")} required className="w-56">
          {({ id, describedBy, required }) => (
            <DatePicker
              id={id}
              label={t("restLabel")}
              locale={locale}
              value={restDate}
              aria-describedby={describedBy}
              required={required}
              labels={pickerLabels.date}
              onValueChange={(value) => setRestDate(value ?? "")}
            />
          )}
        </Field>
        <Field label={t("workedLabel")} required className="w-56">
          {({ id, describedBy, required }) => (
            <DatePicker
              id={id}
              label={t("workedLabel")}
              locale={locale}
              value={workedDate}
              aria-describedby={describedBy}
              required={required}
              labels={pickerLabels.date}
              onValueChange={(value) => setWorkedDate(value ?? "")}
            />
          )}
        </Field>
        <Button
          type="submit"
          variant="soft"
          icon={Plus}
          loading={isPending}
          disabled={!workedDate || !restDate}
        >
          {t("add")}
        </Button>
      </form>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
