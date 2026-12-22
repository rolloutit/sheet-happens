"use client";

import { LockOpen } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState, useTransition } from "react";

import { Button } from "@/src/components/ui/Button";
import { DatePicker } from "@/src/components/ui/DatePicker";
import { Field } from "@/src/components/ui/Field";
import { Select } from "@/src/components/ui/Select";
import { Textarea } from "@/src/components/ui/Textarea";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatDateRangeLabel, formatDateTime } from "@/src/lib/formatting";
import type { AdminPersonRow } from "@/src/server/users";

import { listMemberReopeningsAction, reopenMemberTimeAction } from "./actions";
import type {
  AdminPeopleActionState,
  MemberReopeningRow,
  ReopenMemberTimeActionInput,
} from "./actions.types";

type ReopenValues = Omit<ReopenMemberTimeActionInput, "memberId">;

/**
 * Reopens one member's closed week, or one calendar month's dates, for 24 hours. Lists the
 * member's live reopenings with the time each closes again. Hidden when there is nothing to reopen:
 * while the weekly lock is not live, and for an admin, whom it does not bind.
 */
export function ReopenTimeForm({
  member,
  todayDate,
  onResult,
}: {
  member: AdminPersonRow;
  todayDate: string;
  onResult: (result: AdminPeopleActionState) => void;
}) {
  const t = useTranslations("AdminPeople");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const [values, setValues] = useState<ReopenValues>(() => ({
    scope: "week",
    day: todayDate,
    reason: t("reopen.defaultReason"),
  }));
  const [lockActive, setLockActive] = useState(false);
  const [reopenings, setReopenings] = useState<MemberReopeningRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  async function refresh() {
    const result = await listMemberReopeningsAction(member.id);
    if (result.status === "success") {
      setLockActive(result.lockActive);
      setReopenings(result.reopenings);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void listMemberReopeningsAction(member.id).then((result) => {
      if (cancelled || result.status !== "success") return;
      setLockActive(result.lockActive);
      setReopenings(result.reopenings);
    });
    return () => {
      cancelled = true;
    };
  }, [member.id]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    startTransition(async () => {
      const result = await reopenMemberTimeAction({ memberId: member.id, ...values });
      onResult(result);
      if (result.status === "error") {
        setError(result.message);
        return;
      }
      await refresh();
    });
  }

  if (member.role === "ADMIN") return null;
  if (!lockActive && reopenings.length === 0) return null;

  return (
    <form
      aria-labelledby={`reopen-title-${member.id}`}
      className="grid gap-4 rounded-[var(--radius-lg)] border border-border bg-secondary/30 p-4"
      onSubmit={submit}
    >
      <div>
        <p
          id={`reopen-title-${member.id}`}
          className="font-ui text-sm font-semibold text-foreground"
        >
          {t("reopen.title")}
        </p>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">{t("reopen.description")}</p>
      </div>

      {reopenings.length > 0 ? (
        <ul aria-label={t("reopen.liveTitle")} className="grid gap-1.5">
          {reopenings.map((reopening) => (
            <li
              key={reopening.id}
              className="rounded-[var(--radius-md)] border border-accent-line bg-accent-soft px-3 py-2 text-sm text-foreground [overflow-wrap:anywhere]"
            >
              {t("reopen.liveRow", {
                range: formatDateRangeLabel(reopening.fromDate, reopening.toDate, locale),
                until: formatDateTime(reopening.closesAt, locale),
                by: reopening.openedByName,
              })}
              <span className="block text-xs text-muted-foreground">{reopening.reason}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-[minmax(10rem,1fr)_minmax(10rem,1fr)]">
        <Field label={t("reopen.scope")} required reserveMessageSpace>
          {({ id, describedBy, required }) => (
            <Select
              id={id}
              label={t("reopen.scope")}
              value={values.scope}
              aria-describedby={describedBy}
              required={required}
              labels={pickerLabels.combobox}
              options={[
                { value: "week", label: t("reopen.scopeWeek") },
                { value: "month", label: t("reopen.scopeMonth") },
              ]}
              onValueChange={(value) =>
                setValues((current) => ({ ...current, scope: value as ReopenValues["scope"] }))
              }
            />
          )}
        </Field>

        <Field label={t("reopen.day")} hint={t("reopen.dayHint")} required reserveMessageSpace>
          {({ id, describedBy, required }) => (
            <DatePicker
              id={id}
              label={t("reopen.day")}
              locale={locale}
              value={values.day}
              max={todayDate}
              aria-describedby={describedBy}
              required={required}
              labels={pickerLabels.date}
              onValueChange={(value) => setValues((current) => ({ ...current, day: value ?? "" }))}
            />
          )}
        </Field>
      </div>

      <Field label={t("reopen.reason")} required reserveMessageSpace>
        {({ id, describedBy, invalid, required }) => (
          <Textarea
            id={id}
            value={values.reason}
            aria-describedby={describedBy}
            invalid={invalid}
            required={required}
            onChange={(event) =>
              setValues((current) => ({ ...current, reason: event.target.value }))
            }
          />
        )}
      </Field>

      {error ? (
        <p
          role="alert"
          className="rounded-[var(--radius-md)] border border-destructive/40 bg-destructive-soft px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="submit" icon={LockOpen} loading={isPending}>
          {t("reopen.submit")}
        </Button>
      </div>
    </form>
  );
}
