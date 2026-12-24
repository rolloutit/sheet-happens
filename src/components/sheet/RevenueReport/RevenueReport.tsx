"use client";

import type { Route } from "next";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

import {
  formatHoursWithUnit,
  formatList,
  formatMoney,
  formatMonthLabel,
  formatRate,
} from "@/src/lib/formatting";
import type { ProjectColorToken } from "@/src/lib/project-colors";
import type { FixedFeeRow, Money, RevenueFigures } from "@/src/server/client-billing";
import { Badge } from "../../ui/Badge";
import { ProjectColorSwatch } from "../../ui/ProjectColorSwatch";
import { ResultBanner } from "../../ui/ResultBanner";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { DataTable, type TableColumn } from "../../ui/Table";
import { StatCard } from "../StatCard";
import type { RevenueReportProps } from "./RevenueReport.types";

const VIEWS = ["people", "projects", "months", "lines"] as const;
type View = (typeof VIEWS)[number];

type Row = RevenueFigures & { rowKey: string };

/** What the clients pay for a period: totals, one table at a time, and the fixed-fee projects. */
export function RevenueReport({ report, durationDisplayFormat, ratesHref }: RevenueReportProps) {
  const t = useTranslations("RevenueReport");
  const locale = useLocale();
  const [view, setView] = useState<View>("people");
  const { totals } = report;
  const hours = (minutes: number) => formatHoursWithUnit(minutes, locale, durationDisplayFormat);

  if (report.projects.length === 0) {
    return (
      <div className="rounded-[var(--radius-lg)] border border-dashed border-border bg-secondary/45 px-5 py-10 text-center">
        <p className="font-ui text-sm font-semibold text-foreground">{t("empty.title")}</p>
        <p className="mt-2 text-sm text-muted-foreground">
          {t(report.feesLeftOut ? "empty.feesLeftOut" : "empty.description")}
        </p>
      </div>
    );
  }

  const figures = <T extends Row>(): TableColumn<T>[] => [
    {
      id: "billable",
      header: t("columns.billable"),
      align: "right",
      cell: (row) => <Figure>{hours(row.billableMinutes)}</Figure>,
    },
    {
      id: "nonBillable",
      header: t("columns.nonBillable"),
      align: "right",
      cell: (row) => <Figure muted>{hours(row.nonBillableMinutes)}</Figure>,
    },
    {
      id: "missing",
      header: t("columns.missing"),
      align: "right",
      cell: (row) =>
        row.missingRateMinutes > 0 ? (
          <Figure warning>{hours(row.missingRateMinutes)}</Figure>
        ) : (
          <Figure muted>-</Figure>
        ),
    },
    {
      id: "revenue",
      header: t("columns.revenue"),
      align: "right",
      cell: (row) => <Amounts amounts={row.revenue} />,
    },
  ];
  const table = <T extends Row>(rows: T[], subject: TableColumn<T>[]) => (
    <DataTable
      caption={t(`captions.${view}`)}
      aria-label={t(`captions.${view}`)}
      rows={rows}
      getRowKey={(row) => row.rowKey}
      displayMode="responsive"
      columns={[...subject, ...figures<T>()]}
    />
  );

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 md:grid-cols-3">
        <StatCard
          label={t("stats.revenue")}
          value={totals.revenue.length > 0 ? <Amounts amounts={totals.revenue} plain /> : "-"}
          helperText={totals.revenue.length > 1 ? t("stats.currencies") : undefined}
        />
        <StatCard label={t("stats.billable")} value={hours(totals.billableMinutes)} />
        <StatCard
          tone="neutral"
          label={t("stats.nonBillable")}
          value={hours(totals.nonBillableMinutes)}
        />
      </div>

      {totals.missingRateMinutes > 0 ? (
        <ResultBanner tone="warning">
          {t("missingRates", { hours: hours(totals.missingRateMinutes) })}{" "}
          <Link href={ratesHref as Route} className="font-semibold underline underline-offset-2">
            {t("enterRates")}
          </Link>
        </ResultBanner>
      ) : null}
      {report.declaredRateChanges.length > 0 ? (
        <ResultBanner tone="warning">
          {t("declaredRateChange", {
            months: formatList(
              report.declaredRateChanges.map(({ memberName, projectName, month }) =>
                t("declaredMonth", {
                  ...{ name: memberName, project: projectName },
                  month: formatMonthLabel(`${month}-01`, locale),
                }),
              ),
              locale,
            ),
          })}
        </ResultBanner>
      ) : null}
      {report.feesLeftOut ? <ResultBanner tone="info">{t("feesLeftOut")}</ResultBanner> : null}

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
        {view === "people"
          ? table(
              report.people.map((row) => ({ ...row, rowKey: row.memberId })),
              [
                {
                  id: "person",
                  header: t("columns.person"),
                  mobileLabel: null,
                  cell: (row) => <Subject>{row.memberName}</Subject>,
                },
              ],
            )
          : view === "projects"
            ? table(
                report.projects.map((row) => ({ ...row, rowKey: row.projectId })),
                [
                  {
                    id: "project",
                    header: t("columns.project"),
                    mobileLabel: null,
                    cell: (row) => <ProjectName {...row} />,
                  },
                ],
              )
            : view === "months"
              ? table(
                  report.months.map((row) => ({ ...row, rowKey: row.month })),
                  [
                    {
                      id: "month",
                      header: t("columns.month"),
                      mobileLabel: null,
                      cell: (row) => (
                        <Subject>{formatMonthLabel(`${row.month}-01`, locale)}</Subject>
                      ),
                    },
                  ],
                )
              : table(
                  report.lines.map((row) => ({
                    ...row,
                    rowKey: `${row.memberId}:${row.projectId}`,
                  })),
                  [
                    {
                      id: "project",
                      header: t("columns.project"),
                      mobileLabel: null,
                      cell: (row) => <ProjectName {...row} />,
                    },
                    {
                      id: "person",
                      header: t("columns.person"),
                      cell: (row) => <span className="text-sm">{row.memberName}</span>,
                    },
                    {
                      id: "rates",
                      header: t("columns.rates"),
                      cell: (row) =>
                        row.rates.length > 0 ? (
                          <ul className="grid gap-1 text-sm text-muted-foreground">
                            {row.rates.map((rate, index) => (
                              <li key={index}>
                                {formatRate(rate.hourlyRate, rate.currencyCode, locale)}
                                {row.rates.length > 1 ? ` × ${hours(rate.minutes)}` : null}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <span className="text-sm text-muted-foreground">-</span>
                        ),
                    },
                  ],
                )}
        {view === "people" || view === "lines" ? (
          <p className="text-xs text-muted-foreground">
            {report.fixedFees.some((row) => row.fees.length > 0) ? t("feesNotInTable") : null}
          </p>
        ) : null}
      </section>

      {report.fixedFees.length > 0 ? <FixedFees rows={report.fixedFees} hours={hours} /> : null}
    </div>
  );
}

function FixedFees({ rows, hours }: { rows: FixedFeeRow[]; hours: (minutes: number) => string }) {
  const t = useTranslations("RevenueReport");
  const locale = useLocale();

  return (
    <section aria-label={t("fixedFees.title")} className="grid gap-3">
      <div>
        <h2 className="font-display text-lg font-semibold text-foreground">
          {t("fixedFees.title")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("fixedFees.description")}</p>
      </div>
      <DataTable
        caption={t("fixedFees.title")}
        aria-label={t("fixedFees.title")}
        rows={rows}
        getRowKey={(row) => row.projectId}
        displayMode="responsive"
        columns={[
          {
            id: "project",
            header: t("columns.project"),
            mobileLabel: null,
            cell: (row) => <ProjectName {...row} />,
          },
          {
            id: "fees",
            header: t("columns.fees"),
            align: "right",
            cell: (row) =>
              row.fees.length > 0 ? (
                <Amounts amounts={row.fees} />
              ) : (
                <Figure muted>{t("fixedFees.none")}</Figure>
              ),
          },
          {
            id: "hours",
            header: t("columns.hours"),
            align: "right",
            cell: (row) => <Figure>{hours(row.minutes)}</Figure>,
          },
          {
            id: "effective",
            header: t("columns.effectiveRate"),
            align: "right",
            cell: (row) =>
              row.effectiveRate ? (
                <Figure>
                  {formatRate(row.effectiveRate.amount, row.effectiveRate.currencyCode, locale)}
                </Figure>
              ) : (
                <Figure muted>-</Figure>
              ),
          },
        ]}
      />
    </section>
  );
}

function Subject({ children }: { children: string }) {
  return <span className="font-ui text-sm font-semibold text-foreground">{children}</span>;
}

function ProjectName({
  projectName,
  projectColorToken,
  billingType,
}: {
  projectName: string;
  projectColorToken: string;
  billingType?: "HOURLY" | "FIXED_FEE";
}) {
  const t = useTranslations("RevenueReport");

  return (
    <span className="flex flex-wrap items-center gap-2">
      <ProjectColorSwatch colorToken={projectColorToken as ProjectColorToken} size="sm" />
      <Subject>{projectName}</Subject>
      {billingType === "FIXED_FEE" ? <Badge tone="info">{t("fixedFee")}</Badge> : null}
    </span>
  );
}

function Figure({
  children,
  muted,
  warning,
}: {
  children: string;
  muted?: boolean;
  warning?: boolean;
}) {
  const tone = warning ? "text-warning" : muted ? "text-muted-foreground" : "text-foreground";
  return <span className={`whitespace-nowrap text-sm tabular-nums ${tone}`}>{children}</span>;
}

/** One line per currency. They are never added together. */
function Amounts({ amounts, plain }: { amounts: readonly Money[]; plain?: boolean }) {
  const locale = useLocale();
  if (amounts.length === 0) return <Figure muted>-</Figure>;

  return (
    <span className="inline-grid gap-1">
      {amounts.map(({ amount, currencyCode }) => (
        <span
          key={currencyCode}
          className={
            plain
              ? "whitespace-nowrap"
              : "whitespace-nowrap font-ui text-sm font-semibold tabular-nums text-foreground"
          }
        >
          {formatMoney(amount, currencyCode, locale, { display: "code" })}
        </span>
      ))}
    </span>
  );
}
