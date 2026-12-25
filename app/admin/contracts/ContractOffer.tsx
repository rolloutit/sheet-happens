"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/src/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { usePayLabel } from "@/src/i18n/pay-label";
import { formatDateLabel } from "@/src/lib/formatting";
import { contractRoute, ContractStarter, SignedCopyUpload } from "./ContractLaunchers";
import { subjectName, type ContractRow, type ContractSubject } from "./contract-rows";

/** A row with a pay: only those are offered. */
type OfferedRow = ContractRow & ContractSubject;

/**
 * The question after a pay change: a document now, a signed one that is already there, or neither.
 * A default rate can change several projects at once, and each has an order of its own.
 */
export function ContractOffer({ rows, onClose }: { rows: ContractRow[]; onClose: () => void }) {
  const t = useTranslations("Contracts.offer");
  const tList = useTranslations("Contracts.list");
  const payLabel = usePayLabel();
  const locale = useLocale();
  const [left, setLeft] = useState(() => rows.filter((row): row is OfferedRow => row.pay !== null));
  const [active, setActive] = useState<{ row: OfferedRow; as: "create" | "upload" } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  if (active?.as === "create") {
    return <ContractStarter subject={active.row} onClose={() => setActive(null)} />;
  }
  if (active) {
    return (
      <SignedCopyUpload
        subject={active.row}
        onClose={() => setActive(null)}
        onSaved={(saved) => {
          const others = left.filter((row) => row !== active.row);
          setLeft(others);
          setMessage(saved);
          if (others.length === 0) onClose();
        }}
      />
    );
  }

  const [first] = left;
  if (!first) return null;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{t("title", { kind: first.kind })}</DialogTitle>
          <DialogDescription>
            {t("description", { kind: first.kind, name: first.memberName })}
          </DialogDescription>
        </DialogHeader>
        {message ? <ResultBanner tone="success">{message}</ResultBanner> : null}
        <ul className="divide-y divide-border">
          {left.map((row) => {
            const nameFor = (action: string) =>
              tList("actionFor", { action, subject: subjectName(row) });
            return (
              <li key={row.key} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="grid min-w-0 gap-1 text-sm">
                  <span className="font-ui font-semibold text-foreground">
                    {row.projectName ?? row.memberName}
                  </span>
                  <span className="text-muted-foreground">
                    {t("row", {
                      pay: payLabel(row.kind, row.pay),
                      date: formatDateLabel(row.pay.effectiveFrom, locale),
                    })}
                  </span>
                </div>
                {row.document?.hasText ? (
                  <Button asChild size="sm" variant="soft">
                    <Link
                      href={contractRoute(row.document.id)}
                      aria-label={nameFor(t("newVersion"))}
                    >
                      {t("newVersion")}
                    </Link>
                  </Button>
                ) : row.document ? null : (
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={nameFor(t("upload"))}
                      onClick={() => setActive({ row, as: "upload" })}
                    >
                      {t("upload")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      aria-label={nameFor(t("create"))}
                      onClick={() => setActive({ row, as: "create" })}
                    >
                      {t("create")}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("later")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
