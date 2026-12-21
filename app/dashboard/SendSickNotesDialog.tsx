"use client";

import { Mail, Paperclip, Send } from "lucide-react";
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
import type { SickNoteSendBlocker } from "@/src/server/leave";
import { sendSickNotesAction } from "./actions";

export type SickNoteSendDraft = {
  month: string;
  monthLabel: string;
  /** The notes on screen, hashed: the server refuses if the month changed since. */
  hash: string;
  recipients: string[];
  cc: string[];
  subject: string;
  body: string;
  attachmentMode: "files" | "zip";
  noteCount: number;
  /** Sick leaves of the month still without a note, so the admin sends knowingly. */
  missingCount: number;
  blockers: SickNoteSendBlocker[];
};

const inputClassName =
  "h-11 min-w-0 rounded-[var(--radius-md)] border border-border bg-background px-3 text-sm font-normal";

/**
 * "Orvosi igazolások küldése a könyvelőnek", modelled on the attendance send dialog: who gets
 * what, this one email's subject and body, and one idempotency key per opened dialog, so a double
 * click or a retried request sends once.
 */
export function SendSickNotesDialog({ draft }: { draft: SickNoteSendDraft }) {
  const t = useTranslations("Dashboard.admin.sickNotes.send");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // What the dialog was opened on. The refresh after a send swaps `draft` for the month as it is
  // now, but this dialog keeps sending what it showed: only reopening it picks up new notes, so a
  // stale send is never retried with someone else's attachments under the old text.
  const [shown, setShown] = useState(draft);
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const blocked = draft.blockers.length > 0;

  const reset = () => {
    setShown(draft);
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
        result = await sendSickNotesAction({
          month: shown.month,
          hash: shown.hash,
          idempotencyKey,
          subject,
          body,
        });
      } catch {
        // It may have reached the server: keep the key, so a retry returns the first attempt.
        setError(t("errors.network"));
        return;
      }

      switch (result.status) {
        case "sent":
          notify("success", t("sent", { count: shown.noteCount }));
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
    <div className="grid gap-1.5">
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (pending) return;
          if (next) reset();
          setOpen(next);
        }}
      >
        <DialogTrigger asChild>
          <Button type="button" variant="cta" size="sm" icon={Mail} disabled={blocked}>
            {t("open")}
          </Button>
        </DialogTrigger>
        <DialogContent closeLabel={t("cancel")} className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("title", { month: draft.monthLabel })}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          <dl className="grid gap-2 rounded-[var(--radius-md)] bg-secondary p-3 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-4">
            <dt className="text-muted-foreground">{t("to")}</dt>
            <dd className="break-all">{shown.recipients.join(", ")}</dd>
            {shown.cc.length > 0 ? (
              <>
                <dt className="text-muted-foreground">{t("cc")}</dt>
                <dd className="break-all">{shown.cc.join(", ")}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{t("attachments")}</dt>
            <dd className="flex items-center gap-1.5">
              <Paperclip className="size-4 shrink-0" aria-hidden="true" />
              {t(`attachmentModes.${shown.attachmentMode}`, { count: shown.noteCount })}
            </dd>
          </dl>
          {shown.missingCount > 0 ? (
            <p
              role="status"
              className="rounded-[var(--radius-md)] border border-warning/45 bg-warning-soft px-3 py-2 text-sm"
            >
              {t("missingWarning", { count: shown.missingCount })}
            </p>
          ) : null}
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
              rows={8}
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
        <p className="max-w-xs text-xs leading-5 text-muted-foreground">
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
