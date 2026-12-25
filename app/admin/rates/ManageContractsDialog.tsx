"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { removeSignedCopyAction } from "@/app/admin/contracts/actions";
import { contractRoute, signedCopyHref } from "@/app/admin/contracts/ContractLaunchers";
import { subjectName, type ContractRow } from "@/app/admin/contracts/contract-rows";
import { Badge } from "@/src/components/ui/Badge";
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
import type { ContractSummary } from "@/src/server/contracts";
import { removeBaseSalaryAction } from "./client-billing-actions";

const STATUS_TONES = {
  DRAFT: "neutral",
  DOWNLOADED: "info",
  SIGNED: "success",
  VOID: "neutral",
} as const;
/** Without a signed document, and with a pay that needs one. */
const CAN_UPLOAD: readonly ContractRow["state"][] = ["missing", "draft", "unsigned"];

type Salary = ContractRow["salaries"][number];
type Removal = { what: "copy"; document: ContractSummary } | { what: "salary"; salary: Salary };

/** Every document of one person, and for an employee every salary, with what can be done to each. */
export function ManageContractsDialog({
  row,
  onClose,
  onEditDetails,
  onUpload,
  onAddEarlier,
  onSalaryRemoved,
}: {
  row: ContractRow;
  onClose: () => void;
  onEditDetails: () => void;
  /** Without a document: for one made elsewhere. */
  onUpload: (document?: ContractSummary) => void;
  /** Asks what was paid before the first salary on record, which starts on this day. */
  onAddEarlier: (salaryFrom: string) => void;
  onSalaryRemoved: (message: string) => void;
}) {
  const t = useTranslations("Contracts.manage");
  const locale = useLocale();
  const payLabel = usePayLabel();
  const { kind, salaries } = row;
  const router = useRouter();
  const [removing, setRemoving] = useState<Removal | null>(null);
  const [result, setResult] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const describe = (document: ContractSummary) =>
    t("item", {
      pay: payLabel(kind, document),
      date: formatDateLabel(document.effectiveFrom, locale),
    });

  const describeSalary = (salary: Salary) => {
    const pay = payLabel(kind, salary);
    const from = formatDateLabel(salary.validFrom, locale);
    return salary.validTo
      ? t("salaryRange", { pay, from, to: formatDateLabel(dayBefore(salary.validTo), locale) })
      : t("item", { pay, date: from });
  };

  function remove(removal: Removal) {
    startTransition(async () => {
      const removed =
        removal.what === "copy"
          ? await removeSignedCopyAction(removal.document.id)
          : await removeBaseSalaryAction(removal.salary.id);
      const text = removed.message ?? "";
      setRemoving(null);
      if (removed.status === "success") router.refresh();
      // The row this dialog is about may be gone with the salary.
      if (removed.status === "success" && removal.what === "salary") onSalaryRemoved(text);
      else setResult({ tone: removed.status, text });
    });
  }

  return (
    <Dialog
      open
      // Stays while the removal is on its way, but not while the page behind it refreshes after it.
      onOpenChange={(open) => (open || (pending && removing) ? undefined : onClose())}
    >
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>
            {removing
              ? t(removing.what === "copy" ? "removeTitle" : "removeSalaryTitle")
              : t("title", { kind, subject: subjectName(row) })}
          </DialogTitle>
          <DialogDescription>
            {!removing
              ? t("description", { kind })
              : removing.what === "copy"
                ? `${describe(removing.document)}. ${t("removeBody")}`
                : `${describeSalary(removing.salary)}. ${t("removeSalaryBody")}`}
          </DialogDescription>
        </DialogHeader>
        {removing ? (
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => setRemoving(null)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={pending}
              onClick={() => remove(removing)}
            >
              {t(removing.what === "copy" ? "removeConfirm" : "removeSalaryConfirm")}
            </Button>
          </DialogFooter>
        ) : (
          <>
            {result ? <ResultBanner tone={result.tone}>{result.text}</ResultBanner> : null}
            {kind === "amendment" ? (
              <>
                <h3 className="font-ui text-sm font-semibold text-foreground">{t("salaries")}</h3>
                {salaries.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("noSalaries")}</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {salaries.map((salary, index) => (
                      <li
                        key={salary.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm"
                      >
                        <span>{describeSalary(salary)}</span>
                        {row.ended ? null : (
                          <span className="flex flex-wrap gap-1">
                            {index === 0 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => onAddEarlier(salary.validFrom)}
                              >
                                {t("addEarlier")}
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={`${t("removeSalary")}: ${describeSalary(salary)}`}
                              onClick={() => {
                                setResult(null);
                                setRemoving({ what: "salary", salary });
                              }}
                            >
                              {t("removeSalary")}
                            </Button>
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <h3 className="font-ui text-sm font-semibold text-foreground">{t("documents")}</h3>
              </>
            ) : null}
            {row.history.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("empty", { kind })}</p>
            ) : (
              <ul className="divide-y divide-border">
                {row.history.map((document) => {
                  const nameFor = (action: string) =>
                    `${action}: ${describe(document)}, ${t("version", { version: document.version })}`;
                  return (
                    <li
                      key={document.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <div className="grid justify-items-start gap-1 text-sm">
                        <span className="font-ui font-semibold text-foreground">
                          {describe(document)}
                        </span>
                        <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
                          {t("version", { version: document.version })}
                          <Badge tone={STATUS_TONES[document.status]}>
                            {t(`statuses.${document.status}`)}
                          </Badge>
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {document.hasText ? (
                          <Button asChild size="sm" variant="ghost">
                            <Link href={contractRoute(document.id)} aria-label={nameFor(t("open"))}>
                              {t("open")}
                            </Link>
                          </Button>
                        ) : null}
                        {document.status === "DOWNLOADED" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={nameFor(t("uploadSigned"))}
                            onClick={() => onUpload(document)}
                          >
                            {t("uploadSigned")}
                          </Button>
                        ) : null}
                        {document.hasSignedFile ? (
                          <>
                            <Button asChild size="sm" variant="ghost">
                              <a
                                href={signedCopyHref(document.id)}
                                aria-label={nameFor(t("openSigned"))}
                              >
                                {t("openSigned")}
                              </a>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={nameFor(t("removeSigned"))}
                              onClick={() => {
                                setResult(null);
                                setRemoving({ what: "copy", document });
                              }}
                            >
                              {t("removeSigned")}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <DialogFooter>
              {row.ended ? null : (
                <Button type="button" variant="ghost" onClick={onEditDetails}>
                  {t("editDetails")}
                </Button>
              )}
              {row.ended || !CAN_UPLOAD.includes(row.state) ? null : (
                <Button type="button" variant="soft" onClick={() => onUpload()}>
                  {t("uploadOther", { kind })}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A period ends before its `validTo`; people read the last day. */
function dayBefore(day: string) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}
