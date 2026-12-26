"use client";

import type { Route } from "next";
import Link from "next/link";
import { Check, Pencil, Send, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import {
  formatDateLabel,
  formatDateTime,
  formatMoney,
  formatMonthLabel,
} from "@/src/lib/formatting";
import type { QuickMissingInvoice, QuickSuspect } from "@/src/server/quick";
import { Badge, type BadgeProps } from "../../ui/Badge";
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
import { ResultBanner } from "../../ui/ResultBanner";
import { DataTable } from "../../ui/Table";
import { ReportFigure } from "../ReportCells";
import { InvoiceNumberDialog } from "./InvoiceNumberDialog";
import type { QuickMissingInvoicesProps } from "./QuickMissingInvoices.types";

type SendStatus = NonNullable<QuickMissingInvoice["send"]>["status"];

const SEND_TONES: Record<SendStatus, BadgeProps["tone"]> = {
  PENDING: "info",
  SENT: "warning",
  FAILED: "danger",
  SKIPPED: "neutral",
};

/** `same` and `other` answer whether the item found in QUiCK is this invoice. */
type Question = { kind: "send" | "same" | "other"; invoice: QuickMissingInvoice };

/** The accepted contractor invoices that are not in QUiCK, or are not divided there. */
export function QuickMissingInvoices({
  report,
  timezone,
  pairingHref,
  onSend,
  onDecide,
  onSuggestNumbers,
  onCorrectNumber,
}: QuickMissingInvoicesProps) {
  const t = useTranslations("QuickSplit");
  const locale = useLocale();
  const { invoices, quickError, acceptedCount, sendsOnAccept } = report;
  const [asked, setAsked] = useState<Question | null>(null);
  const [corrected, setCorrected] = useState<QuickMissingInvoice | null>(null);
  const [result, setResult] = useState<Awaited<ReturnType<typeof onSend>> | null>(null);
  const [pending, startTransition] = useTransition();

  function answer({ kind, invoice: { invoiceId, suspect } }: Question) {
    setResult(null);
    startTransition(async () => {
      const next =
        kind === "send" || !suspect
          ? await onSend(invoiceId)
          : await onDecide({ invoiceId, expenseId: suspect.expenseId, isSame: kind === "same" });
      startTransition(() => setResult(next));
    });
  }
  const describe = (item: QuickSuspect) =>
    [
      item.partnerName,
      item.invoiceNumber ?? t("invoices.suspect.noNumber"),
      item.amount && item.currencyCode
        ? formatMoney(item.amount, item.currencyCode, locale)
        : t("invoices.suspect.noAmount"),
      item.fulfilledOn ? formatDateLabel(item.fulfilledOn, locale) : null,
      item.filename,
    ]
      .filter(Boolean)
      .join(", ");
  const monthOf = (month: string) => formatMonthLabel(`${month}-01`, locale);

  if (invoices === null) {
    return (
      <ResultBanner tone={quickError === "not_configured" ? "info" : "warning"}>
        {quickError ? t(`quickErrors.${quickError}`) : null} {t("invoices.notChecked")}
      </ResultBanner>
    );
  }

  const checked = t("invoices.checked", {
    ...{ count: acceptedCount, from: monthOf(report.from), to: monthOf(report.to) },
  });
  const mode = (
    <p className="text-sm text-muted-foreground">
      {t(sendsOnAccept ? "invoices.sendsOnAccept" : "invoices.sendsByHand")}
    </p>
  );
  const banner = result ? <ResultBanner tone={result.status}>{result.message}</ResultBanner> : null;
  if (invoices.length === 0) {
    return (
      <div className="grid gap-4">
        {banner}
        <ResultBanner tone={acceptedCount === 0 ? "info" : "success"}>
          {acceptedCount === 0 ? null : t("invoices.nothingMissing")} {checked}
        </ResultBanner>
        {mode}
      </div>
    );
  }
  const notSplit = invoices.filter(({ reason }) => reason === "not_split").length;
  const missing = invoices.length - notSplit;

  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">
        {checked} {missing > 0 ? t("invoices.missing", { count: missing }) : null}{" "}
        {notSplit > 0 ? t("invoices.notSplit", { count: notSplit }) : null}
      </p>
      {mode}
      {banner}
      {invoices.some(({ reason }) => reason === "no_partner") ? (
        <ResultBanner tone="warning">
          {t("invoices.noPartner")}{" "}
          <Link href={pairingHref as Route} className="font-semibold underline underline-offset-2">
            {t("gaps.openPairing")}
          </Link>
        </ResultBanner>
      ) : null}
      <DataTable
        aria-label={t("invoices.table")}
        rows={invoices}
        getRowKey={({ invoiceId }) => invoiceId}
        displayMode="responsive"
        columns={[
          {
            id: "invoice",
            header: t("invoices.columns.invoice"),
            mobileLabel: null,
            cell: ({ invoiceNumber, memberName, timesheetId, isCancellation }) => (
              <span className="grid gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/admin/timesheets/${timesheetId}` as Route}
                    className="font-ui text-sm font-semibold text-foreground underline-offset-2 hover:underline focus-visible:underline"
                  >
                    {invoiceNumber}
                  </Link>
                  {isCancellation ? (
                    <Badge tone="neutral">{t("invoices.cancellation")}</Badge>
                  ) : null}
                </span>
                <span className="text-xs text-muted-foreground">{memberName}</span>
              </span>
            ),
          },
          {
            id: "month",
            header: t("month"),
            cell: ({ month }) => <ReportFigure>{monthOf(month)}</ReportFigure>,
          },
          {
            id: "accepted",
            header: t("invoices.columns.accepted"),
            cell: ({ acceptedAt }) => (
              <ReportFigure>
                {acceptedAt ? formatDateTime(acceptedAt, locale, { timeZone: timezone }) : "-"}
              </ReportFigure>
            ),
          },
          {
            id: "amount",
            header: t("invoices.columns.amount"),
            align: "right" as const,
            cell: ({ amount, currencyCode }) => (
              <ReportFigure>{formatMoney(amount, currencyCode, locale)}</ReportFigure>
            ),
          },
          {
            id: "state",
            header: t("invoices.columns.state"),
            cell: ({ reason, send, suspect, hasUsableNumber }) => (
              <span className="grid justify-items-start gap-1">
                <span className="flex flex-wrap gap-2">
                  {hasUsableNumber ? null : (
                    <Badge tone="danger">{t("invoices.number.wrong")}</Badge>
                  )}
                  <Badge tone="warning">
                    {suspect ? t("invoices.suspect.state") : t(`comparison.${reason}`)}
                  </Badge>
                  {/* While somebody has to decide, waiting for the next attempt means nothing. */}
                  {send && !suspect ? (
                    <Badge tone={SEND_TONES[send.status]}>
                      {t(`invoices.send.${send.status}`)}
                    </Badge>
                  ) : null}
                </span>
                {send?.lastError || !hasUsableNumber ? (
                  <span className="text-xs text-muted-foreground">
                    {t(
                      `quickErrors.${hasUsableNumber && send?.lastError ? send.lastError : "invalid_number"}`,
                    )}
                  </span>
                ) : null}
                {suspect ? (
                  <span className="text-xs break-words text-foreground">
                    <span className="font-semibold">{t("invoices.suspect.label")}</span>{" "}
                    {describe(suspect)}
                  </span>
                ) : null}
              </span>
            ),
          },
          {
            id: "send",
            header: t("invoices.columns.send"),
            align: "right" as const,
            cell: (invoice) => (
              <span className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={invoice.hasUsableNumber ? "ghost" : "soft"}
                  icon={Pencil}
                  disabled={pending}
                  aria-label={t("invoices.number.buttonFor", {
                    ...{ number: invoice.invoiceNumber, month: monthOf(invoice.month) },
                  })}
                  onClick={() => {
                    setResult(null);
                    setCorrected(invoice);
                  }}
                >
                  {t("invoices.number.button")}
                </Button>
                {invoice.suspect ? (
                  <>
                    {(["same", "other"] as const).map((kind) => (
                      <Button
                        key={kind}
                        type="button"
                        size="sm"
                        variant={kind === "same" ? "soft" : "ghost"}
                        icon={kind === "same" ? Check : X}
                        disabled={pending}
                        aria-label={t(`invoices.suspect.${kind}.buttonFor`, {
                          number: invoice.invoiceNumber,
                        })}
                        onClick={() => setAsked({ kind, invoice })}
                      >
                        {t(`invoices.suspect.${kind}.button`)}
                      </Button>
                    ))}
                  </>
                ) : invoice.canSend ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="soft"
                    icon={Send}
                    disabled={pending}
                    aria-label={t("invoices.sendOne", { number: invoice.invoiceNumber })}
                    onClick={() => setAsked({ kind: "send", invoice })}
                  >
                    {t("invoices.sendButton")}
                  </Button>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    {invoice.isCancellation ? t("invoices.byHand") : null}
                  </span>
                )}
              </span>
            ),
          },
        ]}
      />
      <Dialog open={asked !== null} onOpenChange={(open) => (open ? null : setAsked(null))}>
        {asked ? (
          <DialogContent className="max-w-md" closeLabel={t("invoices.confirm.close")}>
            <DialogHeader>
              <DialogTitle>
                {asked.kind === "send"
                  ? t("invoices.confirm.title")
                  : t(`invoices.suspect.${asked.kind}.title`)}
              </DialogTitle>
              <DialogDescription>
                {t(
                  asked.kind === "send"
                    ? "invoices.confirm.description"
                    : `invoices.suspect.${asked.kind}.description`,
                  {
                    ...{ number: asked.invoice.invoiceNumber, name: asked.invoice.memberName },
                    amount: formatMoney(asked.invoice.amount, asked.invoice.currencyCode, locale),
                    item: asked.invoice.suspect ? describe(asked.invoice.suspect) : "",
                  },
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {t("invoices.confirm.cancel")}
                </Button>
              </DialogClose>
              <DialogClose asChild>
                <Button
                  type="button"
                  icon={asked.kind === "same" ? Check : Send}
                  onClick={() => answer(asked)}
                >
                  {asked.kind === "send"
                    ? t("invoices.confirm.send")
                    : t(`invoices.suspect.${asked.kind}.confirm`)}
                </Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
      {corrected ? (
        <InvoiceNumberDialog
          key={corrected.invoiceId}
          invoice={corrected}
          onSuggestNumbers={onSuggestNumbers}
          onCorrectNumber={onCorrectNumber}
          onClose={() => setCorrected(null)}
          onCorrected={(next) => {
            setCorrected(null);
            setResult(next);
          }}
        />
      ) : null}
    </div>
  );
}
