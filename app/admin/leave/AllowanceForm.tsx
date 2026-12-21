"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";

import { notify } from "@/src/components/sheet/Toast";
import { Button } from "@/src/components/ui/Button";
import { Field } from "@/src/components/ui/Field";
import { FormMessage } from "@/src/components/ui/FormMessage";
import { Input } from "@/src/components/ui/Input";
import { Textarea } from "@/src/components/ui/Textarea";
import { initialLeaveActionState, type LeaveActionState } from "@/app/leave/action-state";
import { useLeaveText } from "@/app/leave/use-leave-labels";
import { setLeaveAllowanceAction } from "./actions";

export type AllowanceFormProps = {
  memberId: string;
  year: number;
  /** The current value in half days, `null` when not set yet. */
  halfDays: number | null;
  note: string | null;
  onSaved?: () => void;
};

/** One employee's vacation allowance for one year: a number of days in half-day steps and a note. */
export function AllowanceForm({ memberId, year, halfDays, note, onSaved }: AllowanceFormProps) {
  const { t } = useLeaveText();
  const [state, formAction, pending] = useActionState(
    setLeaveAllowanceAction,
    initialLeaveActionState,
  );
  const handled = useRef<LeaveActionState | null>(null);
  const idBase = `allowance-${memberId}-${year}`;

  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "success") {
      notify("success", state.message);
      onSaved?.();
    }
  }, [state, onSaved]);

  return (
    <form
      className="grid gap-3"
      aria-label={t("allowance.formLabel", { year })}
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        startTransition(() => formAction(formData));
      }}
    >
      <input type="hidden" name="memberId" value={memberId} />
      <input type="hidden" name="year" value={year} />
      <Field id={`${idBase}-days`} label={t("allowance.daysLabel", { year })} required>
        {({ id, describedBy, invalid }) => (
          <Input
            id={id}
            name="days"
            type="number"
            inputMode="decimal"
            min={0}
            max={100}
            step={0.5}
            defaultValue={halfDays === null ? "" : String(halfDays / 2)}
            aria-describedby={describedBy}
            invalid={invalid}
            required
          />
        )}
      </Field>
      <Field id={`${idBase}-note`} label={t("allowance.noteLabel")}>
        {({ id, describedBy }) => (
          <Textarea
            id={id}
            name="note"
            rows={2}
            maxLength={500}
            defaultValue={note ?? ""}
            placeholder={t("allowance.notePlaceholder")}
            aria-describedby={describedBy}
          />
        )}
      </Field>
      {state.status === "error" ? <FormMessage tone="error">{state.message}</FormMessage> : null}
      <div>
        <Button type="submit" size="sm" disabled={pending} aria-busy={pending || undefined}>
          {t("allowance.save")}
        </Button>
      </div>
    </form>
  );
}
