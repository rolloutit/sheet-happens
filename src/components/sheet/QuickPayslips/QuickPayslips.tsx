"use client";

import type { Route } from "next";
import Link from "next/link";
import { ListChecks, Send } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";

import { formatDateTime, formatHoursWithUnit, formatMoney } from "@/src/lib/formatting";
import { isAmountInput, normalizeAmountInput } from "@/src/lib/rate-amount";
import type { QuickPayslip, QuickPayslipSplit } from "@/src/server/quick";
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
import { Input } from "../../ui/Input";
import { ResultBanner } from "../../ui/ResultBanner";
import { DataTable } from "../../ui/Table";
import { ReportFigure, ReportSubject } from "../ReportCells";
import type { QuickPayslipsProps } from "./QuickPayslips.types";

const SEND_TONES: Record<NonNullable<QuickPayslip["send"]>["status"], BadgeProps["tone"]> = {
  PENDING: "info",
  SENT: "success",
  FAILED: "danger",
  SKIPPED: "neutral",
};
const IN_QUICK_TONES: Record<QuickPayslip["inQuick"], BadgeProps["tone"]> = {
  found: "neutral",
  not_found: "warning",
  no_partner: "warning",
  not_checked: "neutral",
};

const knownGross = ({ gross }: QuickPayslip) => gross?.amount.replace(/\.00$/, "") ?? "";

/** The payslips of a month. An admin confirms the gross salary and the split before one is sent. */
export function QuickPayslips({
  report,
  timezone,
  durationDisplayFormat,
  pairingHref,
  onSplit,
  onApprove,
}: QuickPayslipsProps) {
  const t = useTranslations("QuickSplit");
  const locale = useLocale();
  const { payslips, quickError } = report;
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [split, setSplit] = useState<QuickPayslipSplit | null>(null);
  const [result, setResult] = useState<{ status: "success" | "error"; message: string } | null>(
    null,
  );
  const [pending, startTransition] = useTransition();

  const amountOf = (payslip: QuickPayslip) =>
    normalizeAmountInput(typed[payslip.payslipId] ?? knownGross(payslip));

  function look(payslip: QuickPayslip) {
    setResult(null);
    startTransition(async () => {
      const next = await onSplit({
        ...{ payslipId: payslip.payslipId, grossAmount: amountOf(payslip) },
      });
      startTransition(() => (next.status === "success" ? setSplit(next.split) : setResult(next)));
    });
  }
  function approve({ payslipId, grossAmount, fingerprint }: QuickPayslipSplit) {
    startTransition(async () => {
      const next = await onApprove({ payslipId, grossAmount, fingerprint });
      startTransition(() => setResult(next));
    });
  }

  if (payslips.length === 0) {
    return <ResultBanner tone="info">{t("payslips.empty")}</ResultBanner>;
  }

  return (
    <div className="grid gap-4">
      {quickError ? (
        <ResultBanner tone={quickError === "not_configured" ? "info" : "warning"}>
          {t(`quickErrors.${quickError}`)} {t("payslips.notChecked")}
        </ResultBanner>
      ) : null}
      {payslips.some(({ inQuick }) => inQuick === "no_partner") ? (
        <ResultBanner tone="warning">
          {t("payslips.noPartner")}{" "}
          <Link href={pairingHref as Route} className="font-semibold underline underline-offset-2">
            {t("gaps.openPairing")}
          </Link>
        </ResultBanner>
      ) : null}
      {result ? <ResultBanner tone={result.status}>{result.message}</ResultBanner> : null}
      <DataTable
        aria-label={t("payslips.table")}
        rows={payslips}
        getRowKey={({ payslipId }) => payslipId}
        displayMode="responsive"
        columns={[
          {
            id: "person",
            header: t("payslips.columns.person"),
            mobileLabel: null,
            cell: ({ memberName }) => <ReportSubject>{memberName}</ReportSubject>,
          },
          {
            id: "gross",
            header: t("payslips.columns.gross"),
            width: "15rem",
            cell: (payslip) => (
              <GrossField
                payslip={payslip}
                typed={typed[payslip.payslipId]}
                disabled={!payslip.canApprove || pending}
                onChange={(value) =>
                  setTyped((values) => ({ ...values, [payslip.payslipId]: value }))
                }
              />
            ),
          },
          {
            id: "state",
            header: t("payslips.columns.state"),
            cell: ({ inQuick, send, isReplaced, approvedAt, approvedByName }) => (
              <span className="grid justify-items-start gap-1">
                <span className="flex flex-wrap gap-2">
                  {send ? (
                    <Badge tone={SEND_TONES[send.status]}>
                      {t(`payslips.send.${send.status}`)}
                    </Badge>
                  ) : null}
                  {inQuick === "not_checked" ? null : (
                    <Badge tone={IN_QUICK_TONES[inQuick]}>{t(`payslips.inQuick.${inQuick}`)}</Badge>
                  )}
                </span>
                {approvedAt ? (
                  <span className="text-xs text-muted-foreground">
                    {t("payslips.approved", {
                      ...{ name: approvedByName ?? "–" },
                      time: formatDateTime(approvedAt, locale, { timeZone: timezone }),
                    })}
                  </span>
                ) : null}
                {send?.lastError ? (
                  <span className="text-xs text-muted-foreground">
                    {t(`quickErrors.${send.lastError}`)}
                  </span>
                ) : null}
                {isReplaced ? (
                  <span className="text-xs text-muted-foreground">{t("payslips.replaced")}</span>
                ) : null}
              </span>
            ),
          },
          {
            id: "split",
            header: t("payslips.columns.split"),
            align: "right" as const,
            cell: (payslip) =>
              payslip.canApprove ? (
                <Button
                  type="button"
                  size="sm"
                  variant="soft"
                  icon={ListChecks}
                  disabled={pending || !isAmountInput(amountOf(payslip))}
                  aria-label={t("payslips.lookAt", { name: payslip.memberName })}
                  onClick={() => look(payslip)}
                >
                  {t("payslips.look")}
                </Button>
              ) : (
                <span className="text-sm text-muted-foreground">–</span>
              ),
          },
        ]}
      />
      <Dialog open={split !== null} onOpenChange={(open) => (open ? null : setSplit(null))}>
        {split ? (
          <DialogContent className="max-w-2xl" closeLabel={t("invoices.confirm.close")}>
            <DialogHeader>
              <DialogTitle>{t("payslips.confirm.title", { name: split.memberName })}</DialogTitle>
              <DialogDescription>
                {t("payslips.confirm.description", {
                  amount: formatMoney(split.grossAmount, split.currencyCode, locale),
                })}{" "}
                {t("hoursOfNorm", {
                  hours: formatHoursWithUnit(split.minutes, locale, durationDisplayFormat),
                  norm: formatHoursWithUnit(split.normMinutes, locale, durationDisplayFormat),
                })}
                .
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4">
              {split.holidaysMissing ? (
                <ResultBanner tone="warning">{t("holidaysMissing")}</ResultBanner>
              ) : null}
              <DataTable
                aria-label={t("payslips.confirm.table")}
                rows={split.shares}
                getRowKey={({ costType }) => costType}
                displayMode="responsive"
                density="compact"
                columns={[
                  {
                    id: "costType",
                    header: t("columns.costType"),
                    mobileLabel: null,
                    cell: ({ costType, isNew, projects, isRest }) => (
                      <span className="grid gap-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <ReportSubject>{costType}</ReportSubject>
                          {isNew ? <Badge tone="info">{t("states.pending")}</Badge> : null}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {[
                            ...projects.map(
                              ({ projectName, minutes }) =>
                                `${projectName} (${formatHoursWithUnit(minutes, locale, durationDisplayFormat)})`,
                            ),
                            ...(isRest ? [t("rest")] : []),
                          ].join(", ")}
                        </span>
                      </span>
                    ),
                  },
                  {
                    id: "amount",
                    header: t("payslips.confirm.amount"),
                    align: "right" as const,
                    width: "11rem",
                    cell: ({ amount }) => (
                      <ReportFigure>{formatMoney(amount, split.currencyCode, locale)}</ReportFigure>
                    ),
                  },
                ]}
              />
              <p className="text-sm text-muted-foreground">
                {split.shares.some(({ isNew }) => isNew) ? t("payslips.confirm.newTypes") : null}{" "}
                {t("payslips.confirm.effect")}
              </p>
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {t("invoices.confirm.cancel")}
                </Button>
              </DialogClose>
              <DialogClose asChild>
                <Button type="button" icon={Send} onClick={() => approve(split)}>
                  {t("payslips.confirm.approve")}
                </Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

/** The gross salary, and where it comes from. The table draws it once for a phone, too. */
function GrossField({
  payslip,
  typed,
  disabled,
  onChange,
}: {
  payslip: QuickPayslip;
  typed: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("QuickSplit.payslips");
  const locale = useLocale();
  const id = useId();
  const { gross, memberName } = payslip;
  const value = typed ?? knownGross(payslip);
  const amount = normalizeAmountInput(value);
  const known = gross === null ? "unread" : gross.isApproved ? "approved" : "read";

  return (
    <span className="grid gap-1">
      <Input
        inputMode="decimal"
        autoComplete="off"
        aria-label={t("grossOf", { name: memberName })}
        aria-describedby={id}
        invalid={amount !== "" && !isAmountInput(amount)}
        disabled={disabled}
        value={value}
        onChange={({ target }) => onChange(target.value)}
      />
      <span id={id} className="text-xs text-muted-foreground">
        {isAmountInput(amount) ? `${formatMoney(amount, "HUF", locale)}, ` : null}
        {t(`source.${typed === undefined ? known : "typed"}`)}
      </span>
    </span>
  );
}
