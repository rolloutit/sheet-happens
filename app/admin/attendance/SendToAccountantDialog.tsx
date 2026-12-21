"use client";

import { FileSpreadsheet, Mail, Send } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { notify } from "@/src/components/sheet/Toast";
import { Button } from "@/src/components/ui/Button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/src/components/ui/Dialog";
import { Textarea } from "@/src/components/ui/Textarea";
import type { AttendanceSendBlocker } from "@/src/server/attendance/attendance-send";
import { sendAttendanceToAccountantAction } from "./actions";

export type AttendanceSendDraft = {
  year: number;
  months: number[];
  /** The combined hash of the months on screen: the server refuses if the record moved since. */
  hash: string;
  recipients: string[];
  cc: string[];
  subject: string;
  body: string;
  filename: string;
  blockers: AttendanceSendBlocker[];
};

const inputClassName =
  "h-11 min-w-0 rounded-[var(--radius-md)] border border-border bg-background px-3 text-sm font-normal";

/**
 * "Küldés a könyvelőnek": shows who gets what, lets the admin adjust this one email's subject and
 * body, and sends. One idempotency key per opened dialog, so a double click or a retried request
 * after a dropped connection sends once.
 */
export function SendToAccountantDialog({ draft }: { draft: AttendanceSendDraft }) {
  const t = useTranslations("Attendance.send");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const blocked = draft.blockers.length > 0;

  const reset = () => {
    setSubject(draft.subject);
    setBody(draft.body);
    setError("");
    setIdempotencyKey(crypto.randomUUID());
  };

  const send = () =>
    startTransition(async () => {
      setError("");
      let result;
      try {
        result = await sendAttendanceToAccountantAction({
          year: draft.year,
          months: draft.months,
          hash: draft.hash,
          idempotencyKey,
          subject,
          body,
        });
      } catch {
        // The request may or may not have reached the server: keep the key, so trying again
        // returns the first attempt instead of sending twice.
        setError(t("errors.network"));
        return;
      }

      switch (result.status) {
        case "sent":
          notify("success", t("sent"));
          setOpen(false);
          break;
        case "duplicate":
          notify("info", t("duplicate"));
          setOpen(false);
          break;
        case "failed":
          setError(t("errors.failed"));
          setIdempotencyKey(crypto.randomUUID());
          break;
        case "pending":
          // Whether that attempt's mail went out is not known: keep the key, so pressing Send
          // again cannot send a second copy. Reopening the dialog starts a new attempt.
          setError(t("errors.pending"));
          break;
        case "stale":
          setError(t("errors.stale"));
          break;
        case "blocked":
          setError(result.blockers.map((blocker) => t(`blockers.${blocker}`)).join(" "));
          break;
        default:
          setError(t("errors.generic"));
      }
      router.refresh();
    });

  return (
    <div className="grid justify-items-end gap-1.5">
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (pending) return;
          if (next) reset();
          setOpen(next);
        }}
      >
        <DialogTrigger asChild>
          <Button type="button" variant="cta" icon={Mail} disabled={blocked}>
            {t("open")}
          </Button>
        </DialogTrigger>
        <DialogContent closeLabel={t("cancel")} className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          <dl className="grid gap-2 rounded-[var(--radius-md)] bg-secondary p-3 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-4">
            <dt className="text-muted-foreground">{t("to")}</dt>
            <dd className="break-all">{draft.recipients.join(", ")}</dd>
            {draft.cc.length > 0 ? (
              <>
                <dt className="text-muted-foreground">{t("cc")}</dt>
                <dd className="break-all">{draft.cc.join(", ")}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{t("attachment")}</dt>
            <dd className="flex items-center gap-1.5">
              <FileSpreadsheet className="size-4 shrink-0" aria-hidden="true" />
              {draft.filename}
            </dd>
          </dl>
          <p className="text-xs text-muted-foreground">
            {t("recipientsHint")}{" "}
            <Link
              href={"/settings?section=payroll" as Route}
              className="underline underline-offset-2"
            >
              {t("settingsLink")}
            </Link>
          </p>

          <label className="grid gap-2 text-sm font-semibold">
            {t("subject")}
            <input
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              maxLength={200}
              required
              className={inputClassName}
            />
          </label>
          <label className="grid gap-2 text-sm font-semibold">
            {t("body")}
            <Textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={7}
              maxLength={5000}
              required
            />
          </label>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={pending}>
                {t("cancel")}
              </Button>
            </DialogClose>
            <Button
              type="button"
              variant="cta"
              icon={Send}
              loading={pending}
              disabled={!subject.trim() || !body.trim() || !idempotencyKey}
              onClick={send}
            >
              {pending ? t("sending") : t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {blocked ? (
        <p className="max-w-sm text-right text-xs leading-5 text-muted-foreground">
          {draft.blockers.map((blocker) => t(`blockers.${blocker}`)).join(" ")}{" "}
          {draft.blockers.includes("placeholderRecipient") ? (
            <Link
              href={"/settings?section=payroll" as Route}
              className="underline underline-offset-2"
            >
              {t("settingsLink")}
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
