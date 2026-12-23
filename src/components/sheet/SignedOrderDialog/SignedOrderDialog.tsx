"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { SIGNED_COPY_MAX_BYTES } from "@/src/lib/contracts";
import { Button } from "../../ui/Button";
import { Checkbox } from "../../ui/Checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/Dialog";
import { Dropzone } from "../../ui/Dropzone";
import { ResultBanner } from "../../ui/ResultBanner";
import type { SignedOrderDialogProps } from "./SignedOrderDialog.types";

/**
 * Takes the signed PDF of an order. The app does not read the file, so the admin has to say that its
 * amount and first day are the ones shown here.
 */
export function SignedOrderDialog({
  open,
  memberName,
  projectName,
  rate,
  date,
  pending = false,
  error,
  onOpenChange,
  onSubmit,
}: SignedOrderDialogProps) {
  const t = useTranslations("Contracts");
  const checkboxId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | undefined>();
  const [confirmed, setConfirmed] = useState(false);

  function choose(next: File) {
    const tooLarge = next.size > SIGNED_COPY_MAX_BYTES;
    setFile(tooLarge ? null : next);
    setFileError(tooLarge ? t("errors.file_size") : undefined);
    // It was said about the other file.
    setConfirmed(false);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent
        closeLabel={t("upload.close")}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{t("upload.title")}</DialogTitle>
          <DialogDescription>
            {t("upload.description", { name: memberName, project: projectName, rate, date })}
          </DialogDescription>
        </DialogHeader>
        <Dropzone
          label={file?.name ?? t("upload.file")}
          description={t("upload.fileHint")}
          accept=".pdf,application/pdf"
          disabled={pending}
          error={fileError}
          onFilesSelected={([next]) => next && choose(next)}
          onFilesRejected={() => setFileError(t("errors.file_type"))}
        />
        <div className="flex items-start gap-3">
          <Checkbox
            id={checkboxId}
            checked={confirmed}
            disabled={pending || !file}
            onCheckedChange={(next) => setConfirmed(next === true)}
          />
          <label htmlFor={checkboxId} className="text-sm leading-6 text-foreground">
            {t("upload.confirm", { rate, date })}
          </label>
        </div>
        {error ? <ResultBanner tone="error">{error}</ResultBanner> : null}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            {t("upload.cancel")}
          </Button>
          <Button
            type="button"
            loading={pending}
            disabled={!file || !confirmed}
            onClick={() => file && onSubmit(file)}
          >
            {t("upload.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
