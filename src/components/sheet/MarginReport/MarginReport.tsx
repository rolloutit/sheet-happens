"use client";

import type { Route } from "next";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import {
  formatHoursWithUnit,
  formatList,
  formatMoney,
  formatMonthLabel,
  formatPercent,
} from "@/src/lib/formatting";
import { ratesHref } from "@/src/lib/rates-tabs";
import type { MarginFigures } from "@/src/server/margin";
import { ResultBanner } from "../../ui/ResultBanner";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { DataTable, type TableColumn } from "../../ui/Table";
import { ReportFigure, ReportProject, ReportSubject } from "../ReportCells";
import { StatCard } from "../StatCard";
import type { MarginReportProps } from "./MarginReport.types";

const VIEWS = ["projects", "people", "months"] as const;
type View = (typeof VIEWS)[number];

type Row = MarginFigures & { rowKey: string };

/** Revenue, cost and what is left, with everything that is still missing for it. */
export function MarginReport({
  report,
  durationDisplayFormat,
  clientRatesHref,
  settingsHref,
}: MarginReportProps) {
  const t = useTranslations("MarginReport");
  const locale = useLocale();
  const [view, setView] = useState<View>("projects");
  const { totals, missing, unlogged } = report;
  const hours = (minutes: number) => formatHoursWithUnit(minutes, locale, durationDisplayFormat);
  // Whole forints: the exact ones are in the revenue report and in the timesheets.
  const money = (amount: string) =>
    formatMoney(String(Math.round(Number(amount))), report.currencyCode, locale);
  const month = (value: string) => formatMonthLabel(`${value}-01`, locale);
  const missingRates = report.exchangeRates.filter((rate) => rate.hufRate === null);

  const figures = <T extends Row>(): TableColumn<T>[] => [
    {
      id: "hours",
      header: t("columns.hours"),
      align: "right",
      cell: (row) => <ReportFigure tone="muted">{hours(row.minutes)}</ReportFigure>,
    },
    {
      id: "revenue",
      header: t("columns.revenue"),
      align: "right",
      cell: (row) => <ReportFigure>{money(row.revenue)}</ReportFigure>,
    },
    {
      id: "cost",
      header: t("columns.cost"),
      align: "right",
      cell: (row) => <ReportFigure>{money(row.cost)}</ReportFigure>,
    },
    {
      id: "margin",
      header: t("columns.margin"),
      align: "right",
      cell: (row) =>
        row.margin === null ? (
          <ReportFigure tone="warning">{t("incomplete")}</ReportFigure>
        ) : (
          <span className="font-semibold">
            <ReportFigure tone={Number(row.margin) < 0 ? "danger" : "default"}>
              {money(row.margin)}
            </ReportFigure>
          </span>
        ),
    },
    {
      id: "ratio",
      header: t("columns.ratio"),
      align: "right",
      cell: (row) =>
        row.marginRatio === null ? (
          <ReportFigure tone="muted">-</ReportFigure>
        ) : (
          <ReportFigure tone={row.marginRatio < 0 ? "danger" : "default"}>
            {formatPercent(row.marginRatio, locale)}
          </ReportFigure>
        ),
    },
  ];
  const table = <T extends Row>(rows: T[], subject: TableColumn<T>) => (
    <DataTable
      caption={t(`captions.${view}`)}
      aria-label={t(`captions.${view}`)}
      rows={rows}
      getRowKey={(row) => row.rowKey}
      displayMode="responsive"
      columns={[{ ...subject, mobileLabel: null }, ...figures<T>()]}
    />
  );

  const gaps: { id: string; text: string; href: string; action: string }[] = [];
  if (missing.clientRateMinutes > 0) {
    gaps.push({
      id: "clientRates",
      text: t("missing.clientRates", { hours: hours(missing.clientRateMinutes) }),
      ...{ href: clientRatesHref, action: t("missing.enterClientRates") },
    });
  }
  if (missing.rates.length > 0) {
    gaps.push({
      id: "rates",
      text: t("missing.rates", { names: formatList(missing.rates, locale) }),
      ...{ href: ratesHref("hourly-rates"), action: t("missing.enterRates") },
    });
  }
  if (missing.salaries.length > 0) {
    gaps.push({
      id: "salaries",
      text: t("missing.salaries", { names: formatList(missing.salaries, locale) }),
      ...{ href: ratesHref("salaries"), action: t("missing.enterSalaries") },
    });
  }
  if (missing.contributionMonths.length > 0) {
    const months = formatList(missing.contributionMonths.map(month), locale);
    gaps.push({
      id: "contribution",
      text: t("missing.contribution", { months }),
      ...{ href: settingsHref, action: t("missing.enterSettings") },
    });
  }
  if (missingRates.length > 0) {
    const rates = missingRates.map((rate) =>
      t("missing.exchangeRate", { currency: rate.currencyCode, month: month(rate.month) }),
    );
    gaps.push({
      id: "exchange",
      text: t("missing.exchange", { rates: formatList(rates, locale) }),
      ...{ href: settingsHref, action: t("missing.enterSettings") },
    });
  }

  const notes: ReactNode = (
    <>
      {gaps.length > 0 ? (
        <ResultBanner tone="warning">
          {t("missing.title")}
          <span role="list" className="mt-2 grid gap-1">
            {gaps.map((gap) => (
              <span role="listitem" key={gap.id}>
                {gap.text}{" "}
                <Link
                  href={gap.href as Route}
                  className="font-semibold underline underline-offset-2"
                >
                  {gap.action}
                </Link>
              </span>
            ))}
          </span>
        </ResultBanner>
      ) : null}
      {report.fixedFeeLeftOut ? (
        <ResultBanner tone="info">{t("fixedFeeLeftOut")}</ResultBanner>
      ) : null}
      {unlogged ? (
        <ResultBanner tone="info">
          {unlogged.cost === null
            ? t("unloggedIncomplete", { people: unlogged.people })
            : t("unlogged", { people: unlogged.people, amount: money(unlogged.cost) })}
        </ResultBanner>
      ) : null}
    </>
  );

  if (report.projects.length === 0) {
    return (
      <div className="grid gap-4">
        <div className="rounded-[var(--radius-lg)] border border-dashed border-border bg-secondary/45 px-5 py-10 text-center">
          <p className="font-ui text-sm font-semibold text-foreground">{t("empty.title")}</p>
          <p className="mt-2 text-sm text-muted-foreground">{t("empty.description")}</p>
        </div>
        {notes}
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 md:grid-cols-3">
        <StatCard tone="neutral" label={t("stats.revenue")} value={money(totals.revenue)} />
        <StatCard tone="neutral" label={t("stats.cost")} value={money(totals.cost)} />
        <StatCard
          tone={
            totals.margin === null ? "warning" : Number(totals.margin) < 0 ? "danger" : "success"
          }
          label={t("stats.margin")}
          value={totals.margin === null ? t("incomplete") : money(totals.margin)}
          helperText={
            totals.marginRatio === null
              ? undefined
              : t("stats.ratio", { percent: formatPercent(totals.marginRatio, locale) })
          }
        />
      </div>

      {notes}

      <section aria-label={t("breakdown")} className="grid gap-3">
        <div className="min-w-0 max-w-full overflow-x-auto">
          <SegmentedControl
            label={t("breakdown")}
            value={view}
            onValueChange={(value) => setView(value as View)}
            className="whitespace-nowrap"
            items={VIEWS.map((value) => ({ value, label: t(`views.${value}`) }))}
          />
        </div>
        {view === "projects"
          ? table(
              report.projects.map((row) => ({ ...row, rowKey: row.projectId })),
              {
                id: "project",
                header: t("columns.project"),
                cell: (row) => <ReportProject {...row} />,
              },
            )
          : view === "people"
            ? table(
                report.people.map((row) => ({ ...row, rowKey: row.memberId })),
                {
                  id: "person",
                  header: t("columns.person"),
                  cell: (row) => <ReportSubject>{row.memberName}</ReportSubject>,
                },
              )
            : table(
                report.months.map((row) => ({ ...row, rowKey: row.month })),
                {
                  id: "month",
                  header: t("columns.month"),
                  cell: (row) => <ReportSubject>{month(row.month)}</ReportSubject>,
                },
              )}
        {view === "people" && report.projects.some((row) => row.billingType === "FIXED_FEE") ? (
          <p className="text-xs text-muted-foreground">{t("fixedFeeNotInTable")}</p>
        ) : null}
      </section>
    </div>
  );
}
