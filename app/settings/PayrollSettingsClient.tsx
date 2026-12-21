"use client";

import { Save, TriangleAlert } from "lucide-react";
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/src/components/ui/Button";
import { Textarea } from "@/src/components/ui/Textarea";
import {
  renderAttendanceSubject,
  type AttendanceTemplateLanguage,
} from "@/src/lib/attendance-templates";
import { renderSickNoteSubject } from "@/src/lib/sick-note-templates";
import { cn } from "@/src/lib/utils";
import type { PayrollSettingsValue } from "@/src/server/attendance/payroll-settings";
import { updatePayrollSettingsAction } from "./actions";
import type { PayrollSettingsActionState } from "./actions.types";

const initialState: PayrollSettingsActionState = { status: "idle", message: "" };

const inputClassName =
  "h-11 min-w-0 rounded-[var(--radius-md)] border border-border bg-background px-3 text-sm font-normal aria-invalid:border-destructive";

/**
 * The "Könyvelő" section of /settings: the accountant's addresses, the employer printed on the
 * record, and the email templates, with the subject rendered for the current month as an example.
 */
export function PayrollSettingsClient({
  value,
  example,
}: {
  value: PayrollSettingsValue;
  /** The month the live subject example renders for, from the server so it hydrates the same. */
  example: { year: number; month: number };
}) {
  const t = useTranslations("Settings.payroll");
  const [state, action, pending] = useActionState(updatePayrollSettingsAction, initialState);
  const [subject, setSubject] = useState(value.subjectTemplate);
  const [sickNoteSubject, setSickNoteSubject] = useState(value.sickNoteSubjectTemplate);
  const [language, setLanguage] = useState<AttendanceTemplateLanguage>(value.language);
  const invalid = (field: string) =>
    state.status === "error" && "field" in state && state.field === field ? true : undefined;
  const placeholder = [...value.accountantEmails, ...value.ccEmails].some((email) =>
    /@(.+\.)?example\.com$/i.test(email),
  );

  return (
    <form action={action} className="grid gap-6">
      {placeholder ? (
        <p
          role="status"
          className="flex gap-2 rounded-[var(--radius-md)] border border-warning/45 bg-warning-soft px-4 py-3 text-sm"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t("placeholderWarning")}
        </p>
      ) : null}

      <fieldset className="grid gap-3 border-b border-border pb-6 sm:grid-cols-2">
        <legend className="mb-3 text-sm font-semibold">{t("record")}</legend>
        <label className="grid gap-2 text-sm font-semibold">
          {t("employerName")}
          <input
            name="employerName"
            defaultValue={value.employerName}
            maxLength={200}
            required
            aria-invalid={invalid("employerName")}
            className={inputClassName}
          />
        </label>
        <label className="grid gap-2 text-sm font-semibold">
          {t("workplace")}
          <input
            name="workplace"
            defaultValue={value.workplace}
            maxLength={200}
            required
            aria-invalid={invalid("workplace")}
            className={inputClassName}
          />
        </label>
        <label className="grid gap-2 text-sm font-semibold">
          {t("language")}
          <select
            name="language"
            value={language}
            onChange={(event) => setLanguage(event.target.value === "en" ? "en" : "hu")}
            className={inputClassName}
          >
            <option value="hu">{t("languages.hu")}</option>
            <option value="en">{t("languages.en")}</option>
          </select>
          <span className="text-xs font-normal text-muted-foreground">{t("languageHint")}</span>
        </label>
      </fieldset>

      <fieldset className="grid gap-3 border-b border-border pb-6">
        <legend className="mb-3 text-sm font-semibold">{t("recipients")}</legend>
        <label className="grid gap-2 text-sm font-semibold">
          {t("accountantEmails")}
          <Textarea
            name="accountantEmails"
            rows={2}
            defaultValue={value.accountantEmails.join("\n")}
            required
            invalid={invalid("accountantEmails")}
          />
          <span className="text-xs font-normal text-muted-foreground">{t("emailsHint")}</span>
        </label>
        <label className="grid gap-2 text-sm font-semibold">
          {t("ccEmails")}
          <Textarea
            name="ccEmails"
            rows={2}
            defaultValue={value.ccEmails.join("\n")}
            invalid={invalid("ccEmails")}
          />
        </label>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-3 text-sm font-semibold">{t("email")}</legend>
        <p className="text-xs text-muted-foreground">
          {t("variablesHint", { year: "{year}", months: "{months}" })}
        </p>
        <label className="grid gap-2 text-sm font-semibold">
          {t("subjectTemplate")}
          <input
            name="subjectTemplate"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            maxLength={200}
            required
            aria-invalid={invalid("subjectTemplate")}
            className={inputClassName}
          />
          <span className="text-xs font-normal text-muted-foreground">
            {t("subjectExample", {
              subject: renderAttendanceSubject(subject, {
                year: example.year,
                months: [example.month],
                language,
              }),
            })}
          </span>
        </label>
        <label className="grid gap-2 text-sm font-semibold">
          {t("bodyTemplate")}
          <Textarea
            name="bodyTemplate"
            rows={7}
            defaultValue={value.bodyTemplate}
            maxLength={5000}
            required
            invalid={invalid("bodyTemplate")}
          />
        </label>
      </fieldset>

      <fieldset className="grid gap-3 border-t border-border pt-6">
        <legend className="mb-3 text-sm font-semibold">{t("sickNote.title")}</legend>
        <p className="text-xs text-muted-foreground">
          {t("sickNote.variablesHint", {
            year: "{year}",
            months: "{months}",
            count: "{count}",
            list: "{list}",
          })}
        </p>
        <label className="grid gap-2 text-sm font-semibold">
          {t("subjectTemplate")}
          <input
            name="sickNoteSubjectTemplate"
            value={sickNoteSubject}
            onChange={(event) => setSickNoteSubject(event.target.value)}
            maxLength={200}
            required
            aria-invalid={invalid("sickNoteSubjectTemplate")}
            className={inputClassName}
          />
          <span className="text-xs font-normal text-muted-foreground">
            {t("subjectExample", {
              subject: renderSickNoteSubject(sickNoteSubject, {
                year: example.year,
                month: example.month,
                language,
                count: 2,
                lines: [],
              }),
            })}
          </span>
        </label>
        <label className="grid gap-2 text-sm font-semibold">
          {t("bodyTemplate")}
          <Textarea
            name="sickNoteBodyTemplate"
            rows={7}
            defaultValue={value.sickNoteBodyTemplate}
            maxLength={5000}
            required
            invalid={invalid("sickNoteBodyTemplate")}
          />
        </label>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-semibold">{t("sickNote.attachmentMode")}</legend>
          {(["files", "zip"] as const).map((mode) => (
            <label key={mode} className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="sickNoteAttachmentMode"
                value={mode}
                defaultChecked={value.sickNoteAttachmentMode === mode}
                className="mt-1"
              />
              <span className="grid gap-0.5">
                <span className="font-semibold">{t(`sickNote.modes.${mode}`)}</span>
                <span className="text-xs text-muted-foreground">
                  {t(`sickNote.modeHints.${mode}`)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      </fieldset>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p
          role={state.status === "error" ? "alert" : "status"}
          className={cn(
            "text-sm",
            state.status === "error" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {state.message}
        </p>
        <Button type="submit" icon={Save} loading={pending}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}
