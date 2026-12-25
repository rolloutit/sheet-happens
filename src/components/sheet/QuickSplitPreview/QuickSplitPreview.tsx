"use client";

import type { Route } from "next";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

import { formatHoursWithUnit, formatList, formatMoney } from "@/src/lib/formatting";
import type { QuickComparison, QuickPreviewPerson } from "@/src/server/quick";
import { Badge, type BadgeProps } from "../../ui/Badge";
import { ResultBanner } from "../../ui/ResultBanner";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { DataTable } from "../../ui/Table";
import { ReportFigure, ReportSubject } from "../ReportCells";
import type { QuickSplitPreviewProps } from "./QuickSplitPreview.types";

const TONES: Record<QuickComparison, BadgeProps["tone"]> = {
  matches: "success",
  differs: "danger",
  not_found: "warning",
  no_partner: "warning",
  incomplete: "warning",
  no_invoice: "neutral",
  shared_invoice: "neutral",
  other_currency: "warning",
  not_checked: "neutral",
};

/** One month's cost of every person, divided over QUiCK's cost types, next to what is booked there. */
export function QuickSplitPreview({
  preview,
  durationDisplayFormat,
  pairingHref,
}: QuickSplitPreviewProps) {
  const t = useTranslations("QuickSplit");
  const locale = useLocale();
  const [view, setView] = useState<"all" | "open">("all");
  const { people, quickError, unpairedProjects, withoutTimesheet } = preview;
  const hours = (minutes: number) => formatHoursWithUnit(minutes, locale, durationDisplayFormat);
  const open = people.filter(({ comparison }) => comparison !== "matches");
  const shown = view === "all" ? people : open;

  const gaps = [
    unpairedProjects.length > 0 &&
      t("gaps.projects", { names: formatList(unpairedProjects, locale) }),
    preview.salaryCostTypeMissing && t("gaps.salaryCostType"),
  ].filter((gap) => gap !== false);

  return (
    <div className="grid gap-4">
      {quickError ? (
        <ResultBanner tone={quickError === "not_configured" ? "info" : "warning"}>
          {t(`quickErrors.${quickError}`)} {t("notCompared")}
        </ResultBanner>
      ) : null}
      {gaps.length > 0 ? (
        <ResultBanner tone="warning">
          {t("gaps.title")}
          <span role="list" className="mt-2 grid gap-1">
            {gaps.map((gap) => (
              <span role="listitem" key={gap}>
                {gap}
              </span>
            ))}
          </span>
          <Link
            href={pairingHref as Route}
            className="mt-2 inline-block font-semibold underline underline-offset-2"
          >
            {t("gaps.openPairing")}
          </Link>
        </ResultBanner>
      ) : null}
      {preview.holidaysMissing ? (
        <ResultBanner tone="warning">{t("holidaysMissing")}</ResultBanner>
      ) : null}
      {withoutTimesheet.length > 0 ? (
        <ResultBanner tone="info">
          {t("withoutTimesheet", {
            names: formatList(
              withoutTimesheet.map((row) => `${row.memberName} (${hours(row.minutes)})`),
              locale,
            ),
          })}
        </ResultBanner>
      ) : null}

      {people.length === 0 ? (
        <div className="rounded-[var(--radius-lg)] border border-dashed border-border bg-secondary/45 px-5 py-10 text-center">
          <p className="font-ui text-sm font-semibold text-foreground">{t("empty.title")}</p>
          <p className="mt-2 text-sm text-muted-foreground">{t("empty.description")}</p>
        </div>
      ) : (
        <>
          {quickError ? null : (
            <SegmentedControl
              label={t("views.label")}
              value={view}
              onValueChange={(value) => setView(value as typeof view)}
              className="justify-self-start whitespace-nowrap"
              items={[
                { value: "all", label: t("views.all", { count: people.length }) },
                { value: "open", label: t("views.open", { count: open.length }) },
              ]}
            />
          )}
          {shown.length === 0 ? (
            <ResultBanner tone="success">{t("allMatch")}</ResultBanner>
          ) : (
            shown.map((person) => <Person key={person.key} person={person} hours={hours} />)
          )}
        </>
      )}
    </div>
  );
}

function Person({
  person,
  hours,
}: {
  person: QuickPreviewPerson;
  hours: (minutes: number) => string;
}) {
  const t = useTranslations("QuickSplit");
  const locale = useLocale();
  const { key, memberName, kind, amount, currencyCode, comparison, lines } = person;
  const titleId = `quick-split-${key.replace(":", "-")}`;
  const money = (value: string) => formatMoney(value, currencyCode, locale);
  const isCompared = lines.some(({ booked }) => booked !== null);

  const facts = [
    amount === null
      ? t("amountMissing")
      : t(`amountFrom.${person.amountSource}`, { amount: money(amount) }),
    person.normMinutes === null
      ? t("hours", { hours: hours(person.minutes) })
      : t("hoursOfNorm", { hours: hours(person.minutes), norm: hours(person.normMinutes) }),
    person.invoiceNumber && t("invoice", { number: person.invoiceNumber }),
  ].filter(Boolean);

  return (
    <section
      aria-labelledby={titleId}
      className="grid min-w-0 gap-3 rounded-[var(--radius-lg)] border border-border bg-card p-4 shadow-soft"
    >
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={titleId} className="font-display text-base font-semibold text-foreground">
            {memberName}
          </h2>
          <Badge tone="neutral">{t(`kinds.${kind}`)}</Badge>
          {comparison === "not_checked" ? null : (
            <Badge tone={TONES[comparison]}>{t(`comparison.${comparison}`)}</Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground">{facts.join(" · ")}</p>
      </div>
      <DataTable
        aria-label={t("tableOf", { name: memberName })}
        rows={lines.map((line, index) => ({ ...line, rowKey: String(index) }))}
        getRowKey={(row) => row.rowKey}
        displayMode="responsive"
        density="compact"
        columns={[
          {
            id: "costType",
            header: t("columns.costType"),
            mobileLabel: null,
            cell: ({ costType, projects, isRest }) => {
              const parts = projects.map(
                ({ projectName, minutes }) => `${projectName} (${hours(minutes)})`,
              );
              if (isRest) parts.push(t("rest"));
              return (
                <span className="grid gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    {costType ? (
                      <ReportSubject>{costType.name}</ReportSubject>
                    ) : (
                      <ReportFigure tone="warning">{t("noCostType")}</ReportFigure>
                    )}
                    {costType && costType.state !== "known" ? (
                      <Badge tone={costType.state === "pending" ? "info" : "warning"}>
                        {t(`states.${costType.state}`)}
                      </Badge>
                    ) : null}
                  </span>
                  {parts.length > 0 ? (
                    <span className="text-xs text-muted-foreground">{parts.join(", ")}</span>
                  ) : null}
                </span>
              );
            },
          },
          {
            id: "calculated",
            header: t("columns.calculated"),
            align: "right" as const,
            width: "11rem",
            cell: ({ calculated }) => (
              <ReportFigure tone={calculated === null ? "warning" : "default"}>
                {calculated === null ? t("unknown") : money(calculated)}
              </ReportFigure>
            ),
          },
          ...(isCompared
            ? [
                {
                  id: "booked",
                  header: t("columns.booked"),
                  align: "right" as const,
                  width: "11rem",
                  cell: ({ booked }: (typeof lines)[number]) => (
                    <ReportFigure>{booked === null ? "-" : money(booked)}</ReportFigure>
                  ),
                },
                {
                  id: "difference",
                  header: t("columns.difference"),
                  align: "right" as const,
                  width: "11rem",
                  cell: ({ booked, calculated }: (typeof lines)[number]) => {
                    if (booked === null || calculated === null)
                      return <ReportFigure>-</ReportFigure>;
                    const difference = Number(booked) - Number(calculated);
                    return (
                      <ReportFigure tone={difference === 0 ? "muted" : "default"}>
                        {money(difference.toFixed(2))}
                      </ReportFigure>
                    );
                  },
                },
              ]
            : []),
        ]}
      />
    </section>
  );
}
