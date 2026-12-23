"use client";

import { History, Search, TrendingUp } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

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
import { focusChromeWithinClassName } from "@/src/components/ui/focusRing";
import { FormSection } from "@/src/components/ui/FormSection";
import { ProjectColorSwatch } from "@/src/components/ui/ProjectColorSwatch";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { SegmentedControl } from "@/src/components/ui/SegmentedControl";
import { DataTable } from "@/src/components/ui/Table";
import {
  formatDateLabel,
  formatHoursWithUnit,
  formatRate,
  type DurationDisplayFormat,
} from "@/src/lib/formatting";
import type { SelectOption } from "@/src/lib/member-preferences";
import type { ProjectColorToken } from "@/src/lib/project-colors";
import { cn } from "@/src/lib/utils";
import type { ClientRatePeriodRow, ClientRateRow } from "@/src/server/client-billing";
import { removeClientRateAction } from "./client-billing-actions";
import type { ClientBillingActionState } from "./client-billing-actions.types";
import { PayChangeLauncher, type PayChangeTarget } from "./PayChangeLauncher";

export type ClientRateFilter = "all" | "missing" | "stale";

/** An ended assignment can still be missing a rate for hours that were never billed. */
const lacksRate = (row: ClientRateRow) =>
  row.uncoveredMinutes > 0 || (row.state === "missing" && !row.endedOn);

export function ClientRatesSection({
  rows,
  currencyOptions,
  durationDisplayFormat,
  initialFilter = "all",
}: {
  rows: ClientRateRow[];
  currencyOptions: readonly SelectOption[];
  durationDisplayFormat: DurationDisplayFormat;
  initialFilter?: ClientRateFilter;
}) {
  const t = useTranslations("ClientBilling.rates");
  const tDialog = useTranslations("ClientBilling.dialog");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ClientRateFilter>(initialFilter);
  const [target, setTarget] = useState<PayChangeTarget | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const search = query.trim().toLocaleLowerCase(locale);
  const visible = rows.filter(
    (row) =>
      (!search ||
        row.memberName.toLocaleLowerCase(locale).includes(search) ||
        row.projectName.toLocaleLowerCase(locale).includes(search)) &&
      (filter === "all" || (filter === "missing" ? lacksRate(row) : row.stale)),
  );
  const count = (label: string, value: number) => (value > 0 ? `${label} (${value})` : label);

  return (
    <div id="client-rates" className="scroll-mt-24">
      <FormSection title={t("title")} description={t("description")}>
        <div className="grid gap-3">
          {message ? (
            <ResultBanner
              tone="success"
              onDismiss={() => setMessage(null)}
              dismissLabel={tDialog("close")}
            >
              {message}
            </ResultBanner>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <label
              className={cn(
                "flex h-10 min-w-[min(16rem,100%)] flex-[1_1_18rem] items-center gap-2 rounded-[var(--radius-md)] border border-border bg-card px-3 shadow-soft",
                focusChromeWithinClassName,
              )}
            >
              <Search className="size-4 text-muted-foreground" aria-hidden="true" />
              <span className="sr-only">{t("search")}</span>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("search")}
                className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-subtle-foreground"
              />
            </label>
            <div className="min-w-0 max-w-full overflow-x-auto">
              <SegmentedControl
                label={t("filter")}
                size="sm"
                value={filter}
                onValueChange={(value) => setFilter(value as ClientRateFilter)}
                className="whitespace-nowrap"
                items={[
                  { value: "all", label: t("filters.all") },
                  {
                    value: "missing",
                    label: count(t("filters.missing"), rows.filter(lacksRate).length),
                  },
                  {
                    value: "stale",
                    label: count(t("filters.stale"), rows.filter((row) => row.stale).length),
                  },
                ]}
              />
            </div>
          </div>
          <DataTable
            caption={t("caption")}
            aria-label={t("caption")}
            rows={visible}
            getRowKey={(row) => row.assignmentId}
            displayMode="responsive"
            density="comfortable"
            empty={rows.length === 0 ? t("empty") : t("emptyFiltered")}
            columns={[
              {
                id: "person",
                header: t("columns.person"),
                mobileLabel: t("columns.person"),
                cell: (row) => (
                  <span className="font-ui text-sm font-semibold text-foreground">
                    {row.memberName}
                  </span>
                ),
              },
              {
                id: "project",
                header: t("columns.project"),
                mobileLabel: t("columns.project"),
                cell: (row) => (
                  <div className="grid grid-cols-[auto_1fr] items-baseline gap-2 text-sm text-foreground">
                    <ProjectColorSwatch
                      colorToken={row.projectColorToken as ProjectColorToken}
                      size="sm"
                    />
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>{row.projectName}</span>
                      {row.billingType === "FIXED_FEE" ? (
                        <Badge tone="info">{t("fixedFee")}</Badge>
                      ) : null}
                      {row.endedOn ? <Badge tone="neutral">{t("ended")}</Badge> : null}
                    </div>
                  </div>
                ),
              },
              {
                id: "current",
                header: t("columns.current"),
                mobileLabel: t("columns.current"),
                cell: (row) => (
                  <div className="grid justify-items-start gap-1">
                    {row.current ? (
                      <>
                        <span className="font-ui text-sm font-semibold text-foreground">
                          {formatRate(row.current.hourlyRate, row.current.currencyCode, locale)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {t("since", { date: formatDateLabel(row.current.validFrom, locale) })}
                        </span>
                      </>
                    ) : row.state === "missing" ? (
                      <Badge tone="warning">{t("missing")}</Badge>
                    ) : (
                      <span className="text-sm text-muted-foreground">{t("coveredByFee")}</span>
                    )}
                    {row.uncoveredMinutes > 0 ? (
                      <span className="text-xs text-warning">
                        {t("uncovered", {
                          hours: formatHoursWithUnit(
                            row.uncoveredMinutes,
                            locale,
                            durationDisplayFormat,
                          ),
                        })}
                      </span>
                    ) : null}
                    {row.stale ? <Badge tone="neutral">{t("stale")}</Badge> : null}
                  </div>
                ),
              },
              {
                id: "next",
                header: t("columns.next"),
                mobileLabel: t("columns.next"),
                cell: (row) => (
                  <span className="text-sm text-muted-foreground">
                    {row.next
                      ? t("next", {
                          rate: formatRate(row.next.hourlyRate, row.next.currencyCode, locale),
                          date: formatDateLabel(row.next.validFrom, locale),
                        })
                      : t("noNext")}
                  </span>
                ),
              },
            ]}
            rowActions={(row) => (
              <div className="flex flex-wrap justify-end gap-1 lg:flex-nowrap">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  icon={History}
                  aria-label={t("historyFor", {
                    name: row.memberName,
                    project: row.projectName,
                  })}
                  onClick={() => setHistoryId(row.assignmentId)}
                >
                  {t("history")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="soft"
                  icon={TrendingUp}
                  aria-label={`${tDialog("openFor", { name: row.memberName })}, ${row.projectName}`}
                  onClick={() => {
                    setMessage(null);
                    setTarget({
                      memberId: row.memberId,
                      memberName: row.memberName,
                      assignmentId: row.assignmentId,
                    });
                  }}
                >
                  {tDialog("open")}
                </Button>
              </div>
            )}
          />
        </div>
      </FormSection>

      <PayChangeLauncher
        target={target}
        currencyOptions={currencyOptions}
        onClose={() => setTarget(null)}
        onSaved={setMessage}
      />
      <ClientRateHistoryDialog
        key={historyId ?? "closed"}
        // Read from the rows, so a removal shows as soon as the page has refreshed.
        row={rows.find((row) => row.assignmentId === historyId) ?? null}
        onClose={() => setHistoryId(null)}
      />
    </div>
  );
}

function ClientRateHistoryDialog({
  row,
  onClose,
}: {
  row: ClientRateRow | null;
  onClose: () => void;
}) {
  const t = useTranslations("ClientBilling.rates");
  const tDialog = useTranslations("ClientBilling.dialog");
  const locale = useLocale();
  const router = useRouter();
  const [removing, setRemoving] = useState<ClientRatePeriodRow | null>(null);
  const [result, setResult] = useState<ClientBillingActionState | null>(null);
  const [pending, startTransition] = useTransition();

  const range = (period: ClientRatePeriodRow) =>
    period.validTo
      ? t("period", {
          from: formatDateLabel(period.validFrom, locale),
          // Stored as the first day it no longer applies; people read a last day.
          to: formatDateLabel(dayBefore(period.validTo), locale),
        })
      : t("periodOpen", { from: formatDateLabel(period.validFrom, locale) });
  const money = (period: ClientRatePeriodRow) =>
    formatRate(period.hourlyRate, period.currencyCode, locale);

  function remove(period: ClientRatePeriodRow) {
    startTransition(async () => {
      const next = await removeClientRateAction(period.id);
      setResult(next);
      setRemoving(null);
      if (next.status === "success") router.refresh();
    });
  }

  return (
    <Dialog open={Boolean(row)} onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      {row ? (
        <DialogContent
          closeLabel={tDialog("close")}
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        >
          <DialogHeader className="pr-8">
            <DialogTitle>
              {removing
                ? t("removeTitle")
                : t("historyFor", { name: row.memberName, project: row.projectName })}
            </DialogTitle>
            <DialogDescription className={removing ? undefined : "sr-only"}>
              {removing
                ? t("removeBody", { rate: money(removing), period: range(removing) })
                : t("description")}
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
                {t("removeConfirm")}
              </Button>
            </DialogFooter>
          ) : (
            <>
              {result ? <ResultBanner tone={result.status}>{result.message}</ResultBanner> : null}
              {row.periods.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("historyEmpty")}</p>
              ) : (
                <ul className="divide-y divide-border">
                  {row.periods.map((period) => (
                    <li key={period.id} className="flex items-start justify-between gap-3 py-3">
                      <div className="grid min-w-0 gap-1 text-sm [overflow-wrap:anywhere]">
                        <span className="font-ui font-semibold text-foreground">
                          {money(period)}
                        </span>
                        <span className="text-muted-foreground">{range(period)}</span>
                        {period.note ? (
                          <span className="text-muted-foreground">{period.note}</span>
                        ) : null}
                        <span className="text-xs text-muted-foreground">
                          {t("addedBy", { name: period.createdByName })}
                        </span>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={t("removeFor", {
                          date: formatDateLabel(period.validFrom, locale),
                        })}
                        onClick={() => {
                          setResult(null);
                          setRemoving(period);
                        }}
                      >
                        {t("remove")}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function dayBefore(day: string) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}
