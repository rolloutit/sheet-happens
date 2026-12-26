"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { SignedCopyDialog } from "@/src/components/sheet/SignedCopyDialog";
import {
  TerminationForm,
  type TerminationSubmission,
} from "@/src/components/sheet/TerminationForm";
import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { Card } from "@/src/components/ui/Card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { formatDateLabel } from "@/src/lib/formatting";
import type {
  TerminationDocument,
  TerminationForm as TerminationFormData,
} from "@/src/server/contracts";
import { createTerminationAction, removeSignedCopyAction } from "../../../contracts/actions";
import {
  contractRoute,
  signedCopyHref,
  useSignedCopyUpload,
} from "../../../contracts/ContractLaunchers";

const STATUS_TONES = {
  DRAFT: "neutral",
  DOWNLOADED: "info",
  SIGNED: "success",
  VOID: "neutral",
} as const;

export function TerminationClient({
  form,
  today,
  remainingLeaveDays,
}: {
  form: TerminationFormData;
  today: string;
  remainingLeaveDays: number | null;
}) {
  const t = useTranslations("Termination");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploading, setUploading] = useState<TerminationDocument | null>(null);
  const [removing, setRemoving] = useState<TerminationDocument | null>(null);
  const [pending, startTransition] = useTransition();
  const { details, draft, documents, memberId, memberName } = form;

  function submit(submission: TerminationSubmission) {
    setError(null);
    startTransition(async () => {
      const created = await createTerminationAction({
        memberId,
        ...submission,
        replaces: draft && { id: draft.id, revision: draft.revision },
      });
      if (created.status === "error") setError(created.message);
      else router.push(contractRoute(created.data.id));
    });
  }

  return (
    <div className="grid gap-8">
      <div className="grid gap-3">
        {details ? <ResultBanner tone="info">{t("lawyer")}</ResultBanner> : null}
        {notice ? <ResultBanner tone="success">{notice}</ResultBanner> : null}
      </div>

      {documents.length > 0 ? (
        <section aria-labelledby="termination-documents" className="grid gap-3">
          <h2 id="termination-documents" className="text-lg font-semibold">
            {t("documents.title")}
          </h2>
          <Card className="p-0">
            <ul className="divide-y divide-border">
              {documents.map((document) => (
                <DocumentRow
                  key={document.id}
                  document={document}
                  readOnly={!details}
                  onUpload={() => setUploading(document)}
                  onRemove={() => {
                    setNotice(null);
                    setRemoving(document);
                  }}
                />
              ))}
            </ul>
          </Card>
          {details ? <p className="text-sm leading-6 text-muted-foreground">{t("after")}</p> : null}
        </section>
      ) : null}

      {details ? (
        <section aria-labelledby="termination-form" className="grid gap-4">
          <h2 id="termination-form" className="text-lg font-semibold">
            {t(draft ? "form.titleDraft" : "form.title")}
          </h2>
          {draft ? (
            <ResultBanner tone="warning">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {t("form.draft")}
                <Button asChild variant="link">
                  <Link href={contractRoute(draft.id)}>{t("form.openDraft")}</Link>
                </Button>
              </span>
            </ResultBanner>
          ) : null}
          <TerminationForm
            details={details}
            initial={draft ? initialOf(draft) : undefined}
            today={today}
            remainingLeaveDays={remainingLeaveDays}
            pending={pending}
            error={error}
            onSubmit={submit}
          />
        </section>
      ) : null}

      {uploading ? (
        <SignedUpload
          document={uploading}
          memberName={memberName}
          onClose={() => setUploading(null)}
          onSaved={setNotice}
        />
      ) : null}
      {removing ? (
        <RemoveSignedCopy
          document={removing}
          onClose={() => setRemoving(null)}
          onRemoved={setNotice}
        />
      ) : null}
    </div>
  );
}

/** A draft that went on from a finished text has no form behind it, only what its text says. */
function initialOf(draft: NonNullable<TerminationFormData["draft"]>) {
  const { input, kind, issuedOn, lastDay } = draft;
  if (input) return input;
  return kind === "mutualTermination" ? { kind, issuedOn, lastDay } : { kind, issuedOn };
}

function DocumentRow({
  document,
  readOnly,
  onUpload,
  onRemove,
}: {
  document: TerminationDocument;
  /** The papers of somebody anonymized can only be read. */
  readOnly: boolean;
  onUpload: () => void;
  onRemove: () => void;
}) {
  const t = useTranslations("Termination.documents");
  const tManage = useTranslations("Contracts.manage");
  const locale = useLocale();
  const { id, kind, status, version } = document;
  const name = [t(`kind.${kind}`), ...(version > 1 ? [t("version", { version })] : [])].join(", ");
  const labelOf = (action: string) => t("actionFor", { action, document: name });

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="grid gap-1">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          {name}
          <Badge tone={STATUS_TONES[status]}>{tManage(`statuses.${status}`)}</Badge>
        </span>
        <span className="text-sm text-muted-foreground">
          {t("lastDay", { date: formatDateLabel(document.effectiveFrom, locale) })}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="soft" size="sm">
          <Link href={contractRoute(id)} aria-label={labelOf(t("open"))}>
            {t("open")}
          </Link>
        </Button>
        {status === "DOWNLOADED" && !readOnly ? (
          <Button
            type="button"
            variant="soft"
            size="sm"
            aria-label={labelOf(t("upload"))}
            onClick={onUpload}
          >
            {t("upload")}
          </Button>
        ) : null}
        {status === "SIGNED" ? (
          <Button asChild variant="soft" size="sm">
            <a href={signedCopyHref(id)} aria-label={labelOf(t("openSigned"))}>
              {t("openSigned")}
            </a>
          </Button>
        ) : null}
        {status === "SIGNED" && !readOnly ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={labelOf(tManage("removeSigned"))}
            onClick={onRemove}
          >
            {tManage("removeSigned")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/** For a wrong file: the document waits for its signature again. */
function RemoveSignedCopy({
  document,
  onClose,
  onRemoved,
}: {
  document: TerminationDocument;
  onClose: () => void;
  onRemoved: (message: string) => void;
}) {
  const t = useTranslations("Contracts.manage");
  const tDocuments = useTranslations("Termination.documents");
  const locale = useLocale();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const lastDay = tDocuments("lastDay", { date: formatDateLabel(document.effectiveFrom, locale) });

  function remove() {
    setError(null);
    startTransition(async () => {
      const removed = await removeSignedCopyAction(document.id);
      if (removed.status === "error") {
        setError(removed.message);
        return;
      }
      onRemoved(removed.message ?? "");
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent closeLabel={t("close")}>
        <DialogHeader>
          <DialogTitle>{t("removeTitle")}</DialogTitle>
          <DialogDescription>
            {`${tDocuments(`kind.${document.kind}`)}. ${lastDay}. ${t("removeBody")}`}
          </DialogDescription>
        </DialogHeader>
        {error ? <ResultBanner tone="error">{error}</ResultBanner> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="button" variant="danger" loading={pending} onClick={remove}>
            {t("removeConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SignedUpload({
  document,
  memberName,
  onClose,
  onSaved,
}: {
  document: TerminationDocument;
  memberName: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const locale = useLocale();
  const { error, pending, upload } = useSignedCopyUpload({ onClose, onSaved });

  return (
    <SignedCopyDialog
      open
      kind={document.kind}
      subject={memberName}
      date={formatDateLabel(document.effectiveFrom, locale)}
      pending={pending}
      error={error}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSubmit={(file) => upload(file, { documentId: document.id })}
    />
  );
}
