"use client";

import { UserX } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Button } from "@/src/components/ui/Button";
import { Checkbox } from "@/src/components/ui/Checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import { Field } from "@/src/components/ui/Field";
import { Input } from "@/src/components/ui/Input";
import type { AdminPersonRow } from "@/src/server/users";

import { getAnonymizationPreviewAction, type AnonymizationPreviewResult } from "./actions";

/** Confirms the irreversible erasure: what goes, what stays, and the name typed out. */
export function AnonymizeMemberDialog({
  member,
  pending,
  onClose,
  onConfirm,
}: {
  member: Pick<AdminPersonRow, "id" | "name">;
  pending: boolean;
  onClose: () => void;
  onConfirm: (acceptUnsentSickNotes: boolean) => void;
}) {
  const t = useTranslations("AdminPeople");
  const [result, setResult] = useState<AnonymizationPreviewResult | null>(null);
  const [typedName, setTypedName] = useState("");
  const [acceptUnsent, setAcceptUnsent] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void getAnonymizationPreviewAction(member.id)
      .catch(() => null)
      .then((next) => {
        if (!cancelled) {
          setResult(next ?? { status: "error", message: t("anonymizeDialog.previewFailed") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [member.id, t]);

  const preview = result?.status === "success" ? result.preview : null;
  const unsent = preview?.unsentSickNotes ?? 0;
  const ready =
    preview !== null && typedName.trim() === member.name && (unsent === 0 || acceptUnsent);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("anonymizeDialog.title", { name: member.name })}</DialogTitle>
          <DialogDescription>{t("anonymizeDialog.description")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 text-sm">
          <ul className="grid list-disc gap-1.5 pl-5 text-muted-foreground">
            <li>{t("anonymizeDialog.deleted", { count: preview?.sickNotes ?? 0 })}</li>
            <li>{t("anonymizeDialog.kept")}</li>
            <li>
              {t("anonymizeDialog.documents", {
                payslips: preview?.payslips ?? 0,
                invoices: preview?.invoices ?? 0,
                contracts: preview?.contracts ?? 0,
              })}
            </li>
          </ul>
          <p className="rounded-[var(--radius-md)] border border-destructive/30 bg-destructive-soft px-3 py-2 text-destructive">
            {t("anonymizeDialog.warning")}
          </p>
          {result?.status === "error" ? (
            <p role="alert" className="text-destructive">
              {result.message}
            </p>
          ) : null}
          {unsent > 0 ? (
            <label className="flex items-start gap-2 text-warning">
              <Checkbox
                checked={acceptUnsent}
                disabled={pending}
                onCheckedChange={(checked) => setAcceptUnsent(checked === true)}
              />
              <span>{t("anonymizeDialog.unsent", { count: unsent })}</span>
            </label>
          ) : null}
          <Field label={t("anonymizeDialog.typeName", { name: member.name })}>
            {({ id, describedBy }) => (
              <Input
                id={id}
                value={typedName}
                autoComplete="off"
                disabled={pending}
                aria-describedby={describedBy}
                onChange={(event) => setTypedName(event.target.value)}
              />
            )}
          </Field>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost" disabled={pending}>
              {t("actions.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="danger"
            icon={UserX}
            loading={pending}
            disabled={!ready}
            onClick={() => onConfirm(acceptUnsent)}
          >
            {t("anonymizeDialog.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
