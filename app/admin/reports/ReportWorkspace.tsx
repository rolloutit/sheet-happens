"use client";

import { AlertTriangle, Check, Info, Pencil, RotateCcw, Save, Trash2, Undo2 } from "lucide-react";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { BillableMark, BillableToggle } from "@/src/components/sheet/BillableToggle";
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
import { Input } from "@/src/components/ui/Input";
import { SectionHead } from "@/src/components/ui/SectionHead";
import { Textarea } from "@/src/components/ui/Textarea";
import { useBillableLabels } from "@/src/i18n/billable-labels";
import type { AppLocale } from "@/src/i18n/locales";
import { addUtcDays, parseDateValue, toDateValue } from "@/src/lib/date-values";
import { formatDurationForInput, parseDurationToMinutes } from "@/src/lib/duration";
import {
  formatCount,
  formatDateLabel,
  formatHoursWithUnit,
  formatPeriodRange,
  type DurationDisplayFormat,
} from "@/src/lib/formatting";
import { applyReportLineEdits, type ReportLineEdit } from "@/src/lib/report-line-edits";
import { DAILY_HARD_LIMIT_MINUTES } from "@/src/lib/time-entry-limits";
import type {
  ReportCostFreeLine,
  ReportExportFields,
  ReportSnapshot,
  ReportView,
} from "@/src/server/reports";

import { ReportExportModal } from "./ReportExportModal";
import { ReportTabs } from "./ReportTabs";
import { saveReportLineEditsAction } from "./actions";

type ReportWorkspaceProps = {
  snapshot: ReportSnapshot;
  locale: string;
  filters: ReactNode;
  exportFields: ReportExportFields;
  defaultTitles: Record<AppLocale, string>;
  initialLocale: AppLocale;
  timezone: string;
  durationDisplayFormat: DurationDisplayFormat;
};

export function ReportWorkspace({
  snapshot,
  locale,
  filters,
  exportFields,
  defaultTitles,
  initialLocale,
  timezone,
  durationDisplayFormat,
}: ReportWorkspaceProps) {
  const t = useTranslations("AdminReports");
  const [editMode, setEditMode] = useState(false);
  const [edits, setEdits] = useState<Record<string, Omit<ReportLineEdit, "id">>>({});
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [saveReason, setSaveReason] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [isSaving, startSaving] = useTransition();
  const originalLines = useMemo(
    () => new Map(snapshot.lines.map((line) => [line.id, line])),
    [snapshot.lines],
  );
  const lineEdits = useMemo(
    () => Object.entries(edits).map(([id, edit]) => ({ id, ...edit })),
    [edits],
  );
  const workingSnapshot = useMemo(
    () => applyReportLineEdits(snapshot, lineEdits),
    [lineEdits, snapshot],
  );
  /**
   * The lines taken out of this report, kept in view so each one can be put back: removed by hand,
   * or moved out of the billing filter by a billable correction. They are gone from
   * `workingSnapshot` — that is what keeps them out of every total and the export — so they are
   * read off the source snapshot, with any other overlay on the row still applied.
   */
  const removedLines = useMemo(() => {
    const kept = new Set(workingSnapshot.lines.map((line) => line.id));

    return snapshot.lines
      .filter((line) => !kept.has(line.id))
      .map((line) => ({
        ...line,
        description: edits[line.id]?.description ?? line.description,
        durationMinutes: edits[line.id]?.durationMinutes ?? line.durationMinutes,
      }));
  }, [edits, snapshot.lines, workingSnapshot.lines]);
  /** Only these are deleted when the edits are saved. */
  const deletedCount = lineEdits.filter((edit) => edit.removed).length;
  const { totalMinutes, nonBillableMinutes } = workingSnapshot.summary;
  /**
   * The declared hours this report left out, or `null` when it left none out.
   *
   * Read off the snapshot rather than recounted here: the rows are already gone from `lines` by the
   * time the client sees them, which is exactly why the count travels with the snapshot. An older
   * frozen snapshot has no `exclusions` at all, so the optional chain is what keeps it renderable.
   */
  const declaredHours = snapshot.exclusions?.declaredHours;
  const declaredExclusion =
    declaredHours && (declaredHours.memberCount > 0 || declaredHours.projectCount > 0)
      ? declaredHours
      : null;

  function updateDescription(id: string, description: string) {
    setSavedNotice(null);
    const original = originalLines.get(id);
    if (!original) return;

    updateEdit(id, "description", description === original.description ? undefined : description);
  }

  function updateDuration(id: string, durationMinutes: number) {
    setSavedNotice(null);
    const original = originalLines.get(id);
    if (!original) return;

    updateEdit(
      id,
      "durationMinutes",
      durationMinutes === original.durationMinutes ? undefined : durationMinutes,
    );
  }

  function removeLine(id: string) {
    setSavedNotice(null);
    updateEdit(id, "removed", true);
  }

  function restoreLine(id: string) {
    setSavedNotice(null);
    updateEdit(id, edits[id]?.removed ? "removed" : "billable", undefined);
  }

  function updateBillable(id: string, billable: boolean) {
    setSavedNotice(null);
    const original = originalLines.get(id);
    if (!original) return;

    updateEdit(id, "billable", billable === original.billable ? undefined : billable);
  }

  function updateEdit<Key extends "description" | "durationMinutes" | "billable" | "removed">(
    id: string,
    key: Key,
    value: ReportLineEdit[Key] | undefined,
  ) {
    setEdits((current) => {
      const nextRow = { ...current[id] };

      if (value === undefined) delete nextRow[key];
      else nextRow[key] = value as never;

      if (Object.keys(nextRow).length === 0) {
        const next = { ...current };
        delete next[id];
        return next;
      }

      return { ...current, [id]: nextRow };
    });
  }

  function clearEdits(message?: string) {
    setEdits({});
    setEditMode(false);
    setSaveReason("");
    setSaveError(null);
    setSavedNotice(message ?? null);
  }

  function saveEdits() {
    startSaving(async () => {
      const result = await saveReportLineEditsAction({
        edits: lineEdits,
        reason: saveReason,
      });

      if (result.status === "error") {
        setSaveError(result.message);
        return;
      }

      setSaveDialogOpen(false);
      clearEdits(result.message);
    });
  }

  return (
    <section className="mx-auto grid w-full max-w-[73.75rem] gap-4 px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <SectionHead eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")} />
        <ReportExportModal
          exportFields={exportFields}
          defaultTitles={defaultTitles}
          initialLocale={initialLocale}
          timezone={timezone}
          initialDurationDisplayFormat={durationDisplayFormat}
          disabled={workingSnapshot.lines.length === 0}
          lineEdits={lineEdits}
          nonBillableHours={
            nonBillableMinutes > 0
              ? formatHoursWithUnit(nonBillableMinutes, locale, durationDisplayFormat)
              : null
          }
          canLeaveOutNonBillable={
            snapshot.filters.billing === "all" && nonBillableMinutes < totalMinutes
          }
          onLineEditsSaved={(message) => clearEdits(message)}
        />
      </div>

      <ReportTabs current="hours" />

      {filters}

      {lineEdits.length > 0 ? (
        <div className="sticky top-20 z-20 flex flex-wrap items-center gap-3 rounded-[var(--radius-lg)] border border-warning/45 bg-warning-soft px-4 py-3 shadow-panel">
          <AlertTriangle className="size-5 shrink-0 text-warning" aria-hidden="true" />
          <div className="min-w-52 flex-1">
            <p className="font-ui text-sm font-semibold text-foreground">
              {t("persistence.unsavedTitle", { count: lineEdits.length })}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t("persistence.unsavedDescription")}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={RotateCcw}
            onClick={() => clearEdits()}
          >
            {t("persistence.discard")}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            icon={Save}
            onClick={() => setSaveDialogOpen(true)}
          >
            {t("persistence.save")}
          </Button>
        </div>
      ) : savedNotice ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-[var(--radius-md)] border border-success/35 bg-success-soft px-4 py-3 text-sm font-medium text-success"
        >
          <Check className="size-4 shrink-0" aria-hidden="true" />
          {savedNotice}
        </div>
      ) : null}

      <div className="grid gap-3 md:grid-cols-4">
        <SummaryCard
          label={t("stats.totalHours")}
          value={formatHoursWithUnit(totalMinutes, locale, durationDisplayFormat)}
          note={
            nonBillableMinutes > 0
              ? t("stats.billingSplit", {
                  billable: formatHoursWithUnit(
                    totalMinutes - nonBillableMinutes,
                    locale,
                    durationDisplayFormat,
                  ),
                  nonBillable: formatHoursWithUnit(
                    nonBillableMinutes,
                    locale,
                    durationDisplayFormat,
                  ),
                })
              : undefined
          }
        />
        <SummaryCard
          label={t("stats.period")}
          value={formatPeriod(workingSnapshot.period.start, workingSnapshot.period.end, locale)}
        />
        <SummaryCard
          label={t("stats.people")}
          value={formatCount(workingSnapshot.summary.peopleCount, locale)}
        />
        <SummaryCard
          label={t("stats.projects")}
          value={formatCount(workingSnapshot.summary.projectCount, locale)}
        />
      </div>

      {/*
          §4's disclosure. Excluding declared hours is the decision; hiding the exclusion is not part
          of it — a project with both tracked and declared members reports part of its hours, and
          nothing else on this screen would say so. Counts, never amounts, so the same sentence can
          be read outside the company. It sits above the data rather than in a footnote because it
          qualifies every figure below it.
      */}
      {declaredExclusion ? (
        <p className="flex items-start gap-2 rounded-[var(--radius-md)] border border-border bg-secondary/45 px-4 py-3 text-sm text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t("exclusions.declaredHours", {
            members: declaredExclusion.memberCount,
            projects: declaredExclusion.projectCount,
          })}
        </p>
      ) : null}

      {/* The source snapshot decides "empty", not the working one: a report whose every line was
          removed by hand is still a report, and its removed lines have to stay restorable. */}
      {snapshot.lines.length === 0 ? (
        <div className="rounded-[var(--radius-lg)] border border-border bg-card p-6 shadow-soft">
          <div className="rounded-[var(--radius-lg)] border border-dashed border-border bg-secondary/45 px-5 py-10 text-center">
            <p className="font-ui text-sm font-semibold text-foreground">{t("empty.title")}</p>
            {/* A member whose assignments are all declared stays selectable in the filters, so an
                empty result here is often correct rather than a mistake — and has to say why, or
                it reads as missing data. */}
            <p className="mt-2 text-sm text-muted-foreground">
              {declaredExclusion ? t("empty.declaredOnly") : t("empty.description")}
            </p>
          </div>
        </div>
      ) : (
        <>
          {workingSnapshot.lines.length > 0 ? (
            <>
              <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(24rem,1fr)]">
                <div className="rounded-[var(--radius-lg)] border border-border bg-card px-5 py-5 shadow-soft">
                  <div className="mb-4 font-display text-[15px] font-semibold text-foreground">
                    {t("charts.time")}
                  </div>
                  <WeekBars
                    lines={workingSnapshot.lines}
                    locale={locale}
                    durationDisplayFormat={durationDisplayFormat}
                  />
                </div>

                <div className="rounded-[var(--radius-lg)] border border-border bg-card px-5 py-5 shadow-soft">
                  <div className="mb-4 font-display text-[15px] font-semibold text-foreground">
                    {workingSnapshot.view === "USER" ? t("charts.users") : t("charts.projects")}
                  </div>
                  <DonutBreakdown
                    snapshot={workingSnapshot}
                    locale={locale}
                    durationDisplayFormat={durationDisplayFormat}
                  />
                </div>
              </div>

              <div className="rounded-[var(--radius-lg)] border border-border bg-card px-5 py-5 shadow-soft">
                <div className="mb-4 font-display text-lg font-semibold text-foreground">
                  {workingSnapshot.view === "USER" ? t("charts.projects") : t("charts.users")}
                </div>
                <HorizontalBreakdown
                  snapshot={workingSnapshot}
                  locale={locale}
                  durationDisplayFormat={durationDisplayFormat}
                />
              </div>
            </>
          ) : null}

          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-semibold text-foreground">
                  {t("detail.title")}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">{t("detail.description")}</p>
              </div>
              <Button
                type="button"
                variant="soft"
                size="sm"
                icon={editMode ? Check : Pencil}
                className={editMode ? "border-accent text-accent" : undefined}
                onClick={() => setEditMode((current) => !current)}
              >
                {editMode ? t("detail.editingDone") : t("detail.edit")}
              </Button>
            </div>

            {editMode ? (
              <div className="mb-3 flex items-start gap-2 rounded-[var(--radius-md)] bg-accent-soft px-4 py-3 text-sm leading-relaxed text-muted-foreground">
                <Info className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
                <span>{t("detail.editHint")}</span>
              </div>
            ) : null}

            {workingSnapshot.lines.length > 0 ? (
              <ReportDetail
                snapshot={workingSnapshot}
                locale={locale}
                durationDisplayFormat={durationDisplayFormat}
                editMode={editMode}
                editedIds={new Set(Object.keys(edits))}
                onDescriptionChange={updateDescription}
                onDurationChange={updateDuration}
                onBillableChange={updateBillable}
                onRemove={removeLine}
              />
            ) : (
              <p className="rounded-[var(--radius-lg)] border border-dashed border-border bg-secondary/45 px-5 py-8 text-center text-sm text-muted-foreground">
                {t("detail.allRemoved")}
              </p>
            )}

            {removedLines.length > 0 ? (
              <RemovedLines
                lines={removedLines}
                view={snapshot.view}
                locale={locale}
                durationDisplayFormat={durationDisplayFormat}
                onRestore={restoreLine}
              />
            ) : null}
          </div>
        </>
      )}

      <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <DialogContent closeLabel={t("persistence.cancel")}>
          <DialogHeader>
            <DialogTitle>{t("persistence.dialogTitle")}</DialogTitle>
            <DialogDescription>
              {t("persistence.dialogDescription", { count: lineEdits.length })}
            </DialogDescription>
          </DialogHeader>
          <label className="grid gap-2">
            <span className="font-ui text-xs font-semibold text-foreground">
              {t("persistence.reasonLabel")}
            </span>
            <Textarea
              value={saveReason}
              maxLength={500}
              placeholder={t("persistence.reasonPlaceholder")}
              invalid={Boolean(saveError)}
              onChange={(event) => {
                setSaveReason(event.target.value);
                setSaveError(null);
              }}
            />
          </label>
          {deletedCount > 0 ? (
            <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-destructive/35 bg-destructive-soft px-3 py-2 text-xs leading-relaxed text-foreground">
              <Trash2
                className="mt-0.5 size-4 shrink-0 text-destructive-bright"
                aria-hidden="true"
              />
              {t("persistence.removalWarning", { count: deletedCount })}
            </div>
          ) : null}
          <div className="flex items-start gap-2 rounded-[var(--radius-md)] bg-secondary px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
            {t("persistence.memberVisibility")}
          </div>
          {saveError ? (
            <p role="alert" className="text-sm font-medium text-destructive">
              {saveError}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="soft" onClick={() => setSaveDialogOpen(false)}>
              {t("persistence.cancel")}
            </Button>
            <Button
              type="button"
              variant="primary"
              icon={Save}
              loading={isSaving}
              disabled={!saveReason.trim() || isSaving}
              onClick={saveEdits}
            >
              {t("persistence.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function SummaryCard({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-[var(--radius-lg)] border border-border bg-card px-5 py-4 shadow-soft">
      <p className="font-ui text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {label}
      </p>
      <p className="mt-2 font-display text-3xl font-semibold leading-none text-foreground">
        {value}
      </p>
      {note ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function WeekBars({
  lines,
  locale,
  durationDisplayFormat,
}: {
  lines: ReportCostFreeLine[];
  locale: string;
  durationDisplayFormat: DurationDisplayFormat;
}) {
  const buckets = buildWeekBuckets(lines);
  const maxMinutes = Math.max(1, ...buckets.map((bucket) => bucket.totalMinutes));

  return (
    <div className="flex min-h-52 items-end gap-4 overflow-x-auto pb-1">
      {buckets.map((bucket) => {
        const height = Math.max(12, Math.round((bucket.totalMinutes / maxMinutes) * 142));

        return (
          <div
            key={bucket.key}
            className="flex min-h-48 min-w-16 flex-1 flex-col items-center justify-end gap-2"
          >
            <span className="text-sm font-semibold text-foreground">
              {bucket.totalMinutes
                ? formatHoursWithUnit(bucket.totalMinutes, locale, durationDisplayFormat)
                : ""}
            </span>
            <span
              className="w-12 rounded-t-[var(--radius-md)] bg-accent shadow-[0_12px_28px_rgba(31,128,127,0.18)]"
              style={{ height }}
              aria-hidden="true"
            />
            <span className="font-ui text-[11px] font-semibold uppercase text-muted-foreground">
              {bucket.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function DonutBreakdown({
  snapshot,
  locale,
  durationDisplayFormat,
}: {
  snapshot: ReportSnapshot;
  locale: string;
  durationDisplayFormat: DurationDisplayFormat;
}) {
  const segments = snapshot.groups.map((group, index) => ({
    key: group.key,
    label: group.label,
    percentage: group.percentageOfTotal,
    color: getGroupColor(snapshot.view, group.color, index),
  }));

  return (
    <div className="flex flex-wrap items-center gap-5">
      <div
        className="relative grid size-36 shrink-0 place-items-center rounded-full"
        style={{ background: buildConicGradient(segments) }}
        aria-hidden="true"
      >
        <div className="grid size-24 place-items-center rounded-full bg-card text-center shadow-inner">
          {/* formatHoursWithUnit already carries its own unit ("h" or "3:23"), so unlike the
              siblings above this must not append a second, hardcoded unit label — doing so used
              to render a doubled/mismatched unit under the hour-minute preference. */}
          <span className="font-display text-2xl font-semibold leading-none text-foreground">
            {formatHoursWithUnit(snapshot.summary.totalMinutes, locale, durationDisplayFormat)}
          </span>
        </div>
      </div>
      <div className="min-w-44 flex-1">
        <LegendList segments={segments} />
      </div>
    </div>
  );
}

function HorizontalBreakdown({
  snapshot,
  locale,
  durationDisplayFormat,
}: {
  snapshot: ReportSnapshot;
  locale: string;
  durationDisplayFormat: DurationDisplayFormat;
}) {
  const dimension = snapshot.view === "USER" ? "PROJECT" : "USER";
  const rows = buildBreakdown(snapshot.lines, dimension, snapshot.summary.totalMinutes);

  return (
    <div className="grid gap-2">
      {rows.map((row, index) => (
        <div
          key={row.key}
          className="grid grid-cols-[minmax(8rem,10rem)_1fr_6rem] items-center gap-3 py-1.5"
        >
          <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
            {dimension === "PROJECT" ? (
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: getGroupColor("PROJECT", row.color, index) }}
                aria-hidden="true"
              />
            ) : (
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft font-ui text-[11px] font-bold text-accent">
                {row.initials}
              </span>
            )}
            <span className="truncate">{row.label}</span>
          </span>
          <span className="h-2.5 overflow-hidden rounded-full bg-secondary">
            <span
              className="block h-full rounded-full"
              style={{
                width: `${Math.max(2, row.percentage)}%`,
                backgroundColor: getGroupColor(dimension, row.color, index),
              }}
            />
          </span>
          <span className="text-right text-sm text-muted-foreground">
            <b className="font-display text-foreground">
              {formatHoursWithUnit(row.totalMinutes, locale, durationDisplayFormat)}
            </b>{" "}
            · {Math.round(row.percentage)}%
          </span>
        </div>
      ))}
    </div>
  );
}

function LegendList({
  segments,
}: {
  segments: Array<{ key: string; label: string; percentage: number; color: string }>;
}) {
  return (
    <div className="grid gap-2">
      {segments.map((segment) => (
        <div key={segment.key} className="flex items-center gap-2 text-sm">
          <span
            className="size-2.5 shrink-0 rounded-[3px]"
            style={{ backgroundColor: segment.color }}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{segment.label}</span>
          <span className="font-display font-semibold text-foreground">
            {Math.round(segment.percentage)}%
          </span>
        </div>
      ))}
    </div>
  );
}

function ReportDetail({
  snapshot,
  locale,
  durationDisplayFormat,
  editMode,
  editedIds,
  onDescriptionChange,
  onDurationChange,
  onBillableChange,
  onRemove,
}: {
  snapshot: ReportSnapshot;
  locale: string;
  durationDisplayFormat: DurationDisplayFormat;
  editMode: boolean;
  editedIds: Set<string>;
  onDescriptionChange(id: string, description: string): void;
  onDurationChange(id: string, durationMinutes: number): void;
  onBillableChange(id: string, billable: boolean): void;
  onRemove(id: string): void;
}) {
  const t = useTranslations("AdminReports");
  const tBillable = useTranslations("Billable");
  const billableLabels = useBillableLabels();

  return (
    <div className="overflow-hidden rounded-[var(--radius-lg)] border border-border bg-card shadow-soft">
      {snapshot.groups.map((group) => {
        const lines = snapshot.lines.filter((line) =>
          snapshot.view === "USER" ? line.member.id === group.key : line.project.id === group.key,
        );

        return (
          <div key={group.key} className="border-b border-border last:border-b-0">
            <div className="flex flex-wrap items-center gap-3 bg-secondary/50 px-5 py-4">
              {snapshot.view === "PROJECT" ? (
                <span
                  className="size-3 rounded-full"
                  style={{ backgroundColor: getGroupColor("PROJECT", group.color, 0) }}
                  aria-hidden="true"
                />
              ) : (
                <span className="grid size-9 place-items-center rounded-full bg-accent-soft font-ui text-xs font-bold text-accent">
                  {lines[0]?.member.initials ?? group.label.slice(0, 2).toUpperCase()}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="font-display text-base font-semibold text-foreground">
                  {group.label}
                </div>
                {snapshot.view === "USER" && group.profile ? (
                  <Badge tone={group.profile === "CONTRACTOR" ? "info" : "warning"}>
                    {t(
                      group.profile === "CONTRACTOR"
                        ? "detail.profileContractor"
                        : "detail.profileEmployee",
                    )}
                  </Badge>
                ) : null}
                {snapshot.view === "PROJECT" && group.isInternalProject ? (
                  <Badge tone="warning">{t("detail.internalProject")}</Badge>
                ) : null}
              </div>
              <div className="font-display text-lg font-semibold text-foreground">
                {formatHoursWithUnit(group.totalMinutes, locale, durationDisplayFormat)}
              </div>
            </div>
            <div className="divide-y divide-border/70">
              {lines.map((line) => (
                <div
                  key={line.id}
                  className={
                    editMode
                      ? "grid gap-3 px-5 py-3 md:grid-cols-[minmax(0,1fr)_minmax(10rem,14rem)_7rem_auto] md:items-center"
                      : "grid gap-3 px-5 py-3 md:grid-cols-[minmax(0,1fr)_minmax(10rem,14rem)_7rem] md:items-center"
                  }
                >
                  <div className="min-w-0">
                    {editMode ? (
                      <Input
                        value={line.description}
                        maxLength={1_000}
                        aria-label={t("detail.descriptionInput", { name: line.member.name })}
                        onChange={(event) =>
                          onDescriptionChange(line.id, event.currentTarget.value)
                        }
                      />
                    ) : (
                      <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
                        <span className="truncate">
                          {line.description || t("table.noDescription")}
                        </span>
                        {line.billable ? null : (
                          <span
                            role="img"
                            aria-label={tBillable("notBillable")}
                            title={tBillable("notBillable")}
                            className="shrink-0 text-muted-foreground"
                          >
                            <BillableMark billable={false} className="size-3.5" />
                          </span>
                        )}
                        {editedIds.has(line.id) ? (
                          <Pencil className="size-3 shrink-0 text-accent" aria-hidden="true" />
                        ) : null}
                      </div>
                    )}
                    <div className="mt-1 text-xs text-muted-foreground">
                      {formatDate(line.localDate, locale)}
                    </div>
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {snapshot.view === "USER" ? line.project.name : line.member.name}
                  </div>
                  <div className="font-display text-sm font-semibold text-foreground md:text-right">
                    {editMode ? (
                      <Input
                        // Keyed by the committed minutes so the field's own text resets to it
                        // whenever an edit is accepted or discarded, the same pattern the /time
                        // grid cell uses for its duration input.
                        key={line.durationMinutes}
                        type="text"
                        inputMode="text"
                        defaultValue={formatDurationForInput(
                          line.durationMinutes,
                          durationDisplayFormat,
                        )}
                        aria-label={t("detail.hoursInput", { name: line.member.name })}
                        title={t("detail.hoursInputHint")}
                        className="text-right"
                        onBlur={(event) => {
                          const parsed = parseDurationToMinutes(event.currentTarget.value);
                          const clamped =
                            parsed === null
                              ? null
                              : Math.min(DAILY_HARD_LIMIT_MINUTES, Math.max(0, parsed));

                          // An unparseable, zero, or over-limit value is rejected client-side
                          // rather than committed — the server requires a positive duration, and
                          // silently quantizing whatever was typed is exactly the bug this
                          // replaces (the old `type="number"` input did just that on every
                          // keystroke). Reset back to the last committed value instead.
                          if (clamped === null || clamped === 0) {
                            event.currentTarget.value = formatDurationForInput(
                              line.durationMinutes,
                              durationDisplayFormat,
                            );
                            return;
                          }

                          onDurationChange(line.id, clamped);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            event.currentTarget.blur();
                          }
                        }}
                      />
                    ) : (
                      formatHoursWithUnit(line.durationMinutes, locale, durationDisplayFormat)
                    )}
                  </div>
                  {editMode ? (
                    <div className="flex items-center justify-end gap-1 justify-self-end">
                      {line.project.isInternal ? null : (
                        <BillableToggle
                          billable={line.billable}
                          labels={{
                            ...billableLabels,
                            toggle: t("detail.billableToggle", {
                              name: line.member.name,
                              date: formatDate(line.localDate, locale),
                            }),
                          }}
                          onBillableChange={(billable) => onBillableChange(line.id, billable)}
                        />
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        icon={Trash2}
                        className="text-muted-foreground hover:text-destructive-bright"
                        aria-label={t("detail.removeLine", {
                          name: line.member.name,
                          date: formatDate(line.localDate, locale),
                        })}
                        title={t("detail.removeLineHint")}
                        onClick={() => onRemove(line.id)}
                      />
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The lines left out of the report, each with the way back in. Shown whether or not edit mode is
 * on: a removal is an unsaved change like any other, and the report it shapes is the one about to
 * be exported, so what it leaves out should not depend on which mode the screen happens to be in.
 */
function RemovedLines({
  lines,
  view,
  locale,
  durationDisplayFormat,
  onRestore,
}: {
  lines: ReportCostFreeLine[];
  view: ReportView;
  locale: string;
  durationDisplayFormat: DurationDisplayFormat;
  onRestore(id: string): void;
}) {
  const t = useTranslations("AdminReports");

  return (
    <section
      aria-labelledby="report-removed-lines-title"
      className="mt-4 overflow-hidden rounded-[var(--radius-lg)] border border-dashed border-border bg-card shadow-soft"
    >
      <div className="flex flex-wrap items-start gap-3 bg-secondary/50 px-5 py-4">
        <Trash2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3
            id="report-removed-lines-title"
            className="font-display text-base font-semibold text-foreground"
          >
            {t("detail.removedTitle", { count: lines.length })}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">{t("detail.removedDescription")}</p>
        </div>
      </div>
      <ul className="divide-y divide-border/70">
        {lines.map((line) => (
          <li
            key={line.id}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-5 py-3 md:grid-cols-[minmax(0,1fr)_minmax(10rem,14rem)_7rem_auto]"
          >
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-muted-foreground line-through">
                {line.description || t("table.noDescription")}
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                {formatDate(line.localDate, locale)}
              </div>
            </div>
            <div className="hidden text-sm text-muted-foreground md:block">
              {view === "USER" ? line.member.name : line.project.name}
            </div>
            <div className="hidden font-display text-sm font-semibold text-muted-foreground line-through md:block md:text-right">
              {formatHoursWithUnit(line.durationMinutes, locale, durationDisplayFormat)}
            </div>
            <Button
              type="button"
              variant="soft"
              size="sm"
              icon={Undo2}
              aria-label={t("detail.restoreLine", {
                name: line.member.name,
                date: formatDate(line.localDate, locale),
              })}
              onClick={() => onRestore(line.id)}
            >
              {t("detail.restore")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function buildBreakdown(lines: ReportCostFreeLine[], dimension: ReportView, totalMinutes: number) {
  const rows = new Map<
    string,
    {
      key: string;
      label: string;
      color: string | null;
      initials: string | null;
      totalMinutes: number;
      percentage: number;
    }
  >();

  for (const line of lines) {
    const key = dimension === "PROJECT" ? line.project.id : line.member.id;
    const existing = rows.get(key) ?? {
      key,
      label: dimension === "PROJECT" ? line.project.name : line.member.name,
      color: dimension === "PROJECT" ? line.project.color : null,
      initials: dimension === "USER" ? line.member.initials : null,
      totalMinutes: 0,
      percentage: 0,
    };

    existing.totalMinutes += line.durationMinutes;
    rows.set(key, existing);
  }

  return [...rows.values()]
    .map((row) => ({
      ...row,
      percentage: totalMinutes === 0 ? 0 : (row.totalMinutes / totalMinutes) * 100,
    }))
    .sort((left, right) => right.totalMinutes - left.totalMinutes);
}

function buildConicGradient(segments: Array<{ percentage: number; color: string }>) {
  if (segments.length === 0) return "var(--secondary)";

  let cursor = 0;
  return `conic-gradient(${segments
    .map((segment) => {
      const start = cursor;
      const end = cursor + segment.percentage;
      cursor = end;
      return `${segment.color} ${start}% ${end}%`;
    })
    .join(", ")})`;
}

const userChartColors = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
];

function getGroupColor(view: ReportView, color: string | null, index: number) {
  if (view === "PROJECT" && color) return color;
  return userChartColors[index % userChartColors.length] ?? "var(--chart-1)";
}

function buildWeekBuckets(lines: ReportCostFreeLine[]) {
  const buckets = new Map<string, { key: string; label: string; totalMinutes: number }>();

  for (const line of lines) {
    const date = parseDateValue(line.localDate);
    if (!date) continue;

    const weekStart = addUtcDays(date, -((date.getUTCDay() + 6) % 7));
    const key = toDateValue(weekStart);
    const existing = buckets.get(key) ?? { key, label: key.slice(5), totalMinutes: 0 };

    existing.totalMinutes += line.durationMinutes;
    buckets.set(key, existing);
  }

  return [...buckets.values()].sort((left, right) => left.key.localeCompare(right.key));
}

function formatDate(value: string, locale: string) {
  return formatDateLabel(value, locale, { style: "short" });
}

function formatPeriod(start: string, end: string, locale: string) {
  return formatPeriodRange(start, end, locale, { style: "short" });
}
