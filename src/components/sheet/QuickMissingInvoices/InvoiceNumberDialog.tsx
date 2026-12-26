"use client";

import { Check, ExternalLink } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState, useTransition, type FormEvent } from "react";

import { formatMoney, formatMonthLabel } from "@/src/lib/formatting";
import type { InvoiceNumberSuggestion } from "@/src/server/quick";
import { Button } from "../../ui/Button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/Dialog";
import { Field } from "../../ui/Field";
import { Input } from "../../ui/Input";
import { ResultBanner } from "../../ui/ResultBanner";
import { Skeleton } from "../../ui/Skeleton";
import type { InvoiceNumberDialogProps } from "./QuickMissingInvoices.types";

/** Corrects the number of one accepted invoice, with what QUiCK and the PDF say it may be. */
export function InvoiceNumberDialog({
  invoice,
  onSuggestNumbers,
  onCorrectNumber,
  onClose,
  onCorrected,
}: InvoiceNumberDialogProps) {
  const t = useTranslations("QuickSplit.invoices.number");
  const locale = useLocale();
  const { invoiceId, invoiceNumber, memberName, month, amount, currencyCode } = invoice;
  const [number, setNumber] = useState(invoice.hasUsableNumber ? invoiceNumber : "");
  /** Null while they are looked for. */
  const [suggestions, setSuggestions] = useState<InvoiceNumberSuggestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The months that have this number too, once the server has said so. */
  const [sharedWith, setSharedWith] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();
  // Correcting it makes it due again.
  const isInQueue = invoice.send?.status === "PENDING" || invoice.send?.status === "FAILED";
  const monthOf = (value: string) => formatMonthLabel(`${value}-01`, locale);

  useEffect(() => {
    let isOpen = true;
    // Without suggestions it can still be typed in.
    onSuggestNumbers(invoiceId).then(
      (result) => {
        if (isOpen) setSuggestions(result.status === "success" ? result.suggestions : []);
      },
      () => {
        if (isOpen) setSuggestions([]);
      },
    );
    return () => {
      isOpen = false;
    };
  }, [invoiceId, onSuggestNumbers]);

  function change(value: string) {
    setNumber(value);
    setError(null);
    setSharedWith([]);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await onCorrectNumber({
        ...{ invoiceId, from: invoiceNumber, to: number, isShared: sharedWith.length > 0 },
      });
      startTransition(() => {
        if (result.status === "success") onCorrected(result);
        else if (result.status === "shared") setSharedWith(result.months);
        else setError(result.message);
      });
    });
  }

  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent className="max-w-md" closeLabel={t("close")}>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>
              {t("description", {
                ...{ name: memberName, month: monthOf(month), number: invoiceNumber },
                amount: formatMoney(amount, currencyCode, locale),
              })}
            </DialogDescription>
          </DialogHeader>
          {isInQueue ? <ResultBanner tone="info">{t("goesOn")}</ResultBanner> : null}
          <a
            href={`/admin/timesheets/${invoice.timesheetId}/invoice/${invoiceId}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 justify-self-start text-sm font-semibold underline underline-offset-2"
          >
            {t("openPdf")}
            <ExternalLink aria-hidden="true" className="size-4" />
          </a>
          <section aria-label={t("suggestions")} className="grid gap-2">
            {suggestions === null ? (
              <div role="status" className="grid gap-2">
                <span className="text-sm text-muted-foreground">{t("looking")}</span>
                <Skeleton className="h-10" />
              </div>
            ) : suggestions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noSuggestion")}</p>
            ) : (
              suggestions.map((suggestion, index) => (
                <Button
                  key={`${suggestion.invoiceNumber}-${index}`}
                  type="button"
                  variant="soft"
                  size="sm"
                  disabled={pending}
                  className="h-auto justify-start py-2 text-left whitespace-normal"
                  onClick={() => change(suggestion.invoiceNumber)}
                >
                  <span className="grid gap-0.5">
                    <span className="break-all">{suggestion.invoiceNumber}</span>
                    <span className="text-xs font-normal">{describe(suggestion)}</span>
                  </span>
                </Button>
              ))
            )}
          </section>
          <Field label={t("label")} error={error} hint={t("hint")} required>
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                value={number}
                maxLength={120}
                autoComplete="off"
                disabled={pending}
                invalid={invalid}
                aria-describedby={describedBy}
                onChange={(event) => change(event.target.value)}
              />
            )}
          </Field>
          {sharedWith.length > 0 ? (
            <ResultBanner tone="warning">
              {t("shared", { months: sharedWith.map(monthOf).join(", ") })}
            </ResultBanner>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={pending}>
                {t("cancel")}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              icon={Check}
              disabled={pending || !number.trim() || number.trim() === invoiceNumber}
            >
              {sharedWith.length > 0 ? t("saveShared") : t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );

  function describe({ inQuick, isOnPdf }: InvoiceNumberSuggestion) {
    if (!inQuick) return t("onPdf");
    const found = inQuick.currencyCode
      ? formatMoney(inQuick.amount, inQuick.currencyCode, locale)
      : inQuick.amount;
    return t(isOnPdf ? "inBoth" : "inQuick", { amount: found });
  }
}
