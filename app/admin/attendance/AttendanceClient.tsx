"use client";

import { Download, Eye } from "lucide-react";
import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { notify } from "@/src/components/sheet/Toast";
import { Button } from "@/src/components/ui/Button";
import { ChipButton } from "@/src/components/ui/ChipButton";
import { SectionHead } from "@/src/components/ui/SectionHead";
import { Select } from "@/src/components/ui/Select";
import {
  formatDateLabel,
  formatDateTime,
  formatDecimalHours,
  formatMonthLabel,
  formatMonthName,
  formatWeekdayLabel,
} from "@/src/lib/formatting";
import { cn } from "@/src/lib/utils";
import { formatSlotTime } from "@/src/lib/work-schedules";
import type {
  AttendanceCell,
  AttendanceChange,
  AttendanceLeaveKind,
  AttendanceMonth,
} from "@/src/server/attendance/attendance-month";
import { acknowledgeAttendanceMonthAction } from "./actions";
import { AttendanceExportLog, type AttendanceExportView } from "./AttendanceExportLog";
import { SendToAccountantDialog, type AttendanceSendDraft } from "./SendToAccountantDialog";

export type AttendanceMonthView = AttendanceMonth & {
  hash: string;
  acknowledged: {
    at: string;
    byName: string;
    changed: boolean;
    changes: AttendanceChange[];
  } | null;
};

export type AttendanceClientProps = {
  year: number;
  selectedMonths: number[];
  years: number[];
  months: AttendanceMonthView[];
  timezone: string;
  missingHolidayYears: number[];
  unreviewedNames: string[];
  withoutAllowanceNames: string[];
  sendDraft: AttendanceSendDraft;
  exports: AttendanceExportView[];
};

/** How many changes a banner lists before it summarises the rest. */
const CHANGES_SHOWN = 12;

export function AttendanceClient({
  year,
  selectedMonths,
  years,
  months,
  timezone,
  missingHolidayYears,
  unreviewedNames,
  withoutAllowanceNames,
  sendDraft,
  exports,
}: AttendanceClientProps) {
  const t = useTranslations("Attendance");
  const locale = useLocale();
  const router = useRouter();
  const holidaysMissing = missingHolidayYears.length > 0;

  const navigate = (nextYear: number, nextMonths: number[]) => {
    router.push(`/admin/attendance?year=${nextYear}&months=${nextMonths.join(",")}` as Route, {
      scroll: false,
    });
  };

  const toggleMonth = (month: number) => {
    const next = selectedMonths.includes(month)
      ? selectedMonths.filter((value) => value !== month)
      : [...selectedMonths, month].sort((a, b) => a - b);
    if (next.length > 0) navigate(year, next);
  };

  const downloadHref = `/api/admin/attendance?year=${year}&months=${selectedMonths.join(",")}`;

  return (
    <section className="mx-auto grid w-full max-w-7xl gap-6 px-4 py-8 sm:px-6 lg:px-8">
      <SectionHead
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <div className="flex flex-wrap items-start justify-end gap-2">
            {holidaysMissing ? (
              <Button type="button" variant="soft" icon={Download} disabled>
                {t("download")}
              </Button>
            ) : (
              <Button asChild variant="soft" icon={Download}>
                <a href={downloadHref} download>
                  {t("download")}
                </a>
              </Button>
            )}
            {/* Keyed on the months so a new selection starts a fresh draft. */}
            <SendToAccountantDialog key={`${year}-${selectedMonths.join(",")}`} draft={sendDraft} />
          </div>
        }
      />

      <div className="flex flex-wrap items-end gap-4">
        <div className="w-32">
          <Select
            label={t("year")}
            value={String(year)}
            onValueChange={(next) => navigate(Number(next), selectedMonths)}
            options={years.map((option) => ({ value: String(option), label: String(option) }))}
          />
        </div>
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
            {t("months")}
          </legend>
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: 12 }, (_, index) => index + 1).map((month) => (
              <ChipButton
                key={month}
                type="button"
                selected={selectedMonths.includes(month)}
                aria-pressed={selectedMonths.includes(month)}
                onClick={() => toggleMonth(month)}
              >
                {formatMonthName(`${year}-${String(month).padStart(2, "0")}-01`, locale)}
              </ChipButton>
            ))}
          </div>
        </fieldset>
      </div>

      {holidaysMissing ? (
        <Notice tone="error">
          {t("notices.holidaysUnavailable", { years: missingHolidayYears.join(", ") })}
        </Notice>
      ) : null}
      {unreviewedNames.length > 0 ? (
        <Notice>{t("notices.unreviewed", { names: unreviewedNames.join(", ") })}</Notice>
      ) : null}
      {withoutAllowanceNames.length > 0 ? (
        <Notice>
          {t("notices.noAllowance", { year, names: withoutAllowanceNames.join(", ") })}
        </Notice>
      ) : null}

      {months.map((month) => (
        <MonthSection
          key={month.month}
          month={month}
          timezone={timezone}
          holidaysMissing={holidaysMissing}
        />
      ))}

      <AttendanceExportLog year={year} exports={exports} timezone={timezone} />
    </section>
  );
}

function Notice({ tone = "warning", children }: { tone?: "warning" | "error"; children: string }) {
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "rounded-[var(--radius-lg)] border px-4 py-3 text-sm text-foreground",
        tone === "error"
          ? "border-destructive/45 bg-destructive/10"
          : "border-warning/45 bg-warning-soft",
      )}
    >
      {children}
    </p>
  );
}

function useCellText() {
  const t = useTranslations("Attendance");
  const locale = useLocale();
  const time = (start: number, end: number) =>
    t("cells.time", { start: formatSlotTime(start), end: formatSlotTime(end) });
  const leave = (kind: AttendanceLeaveKind) => t(kind === "sick" ? "cells.sick" : "cells.vacation");
  const half = (kind: AttendanceLeaveKind) =>
    t(kind === "sick" ? "cells.halfSick" : "cells.halfVacation");

  /** One line describing a cell, for the change list. */
  const describe = (cell: AttendanceCell) => {
    switch (cell.kind) {
      case "work":
        return time(cell.start, cell.end);
      case "leave":
        return leave(cell.leave);
      case "halfLeave":
        return `${time(cell.start, cell.end)} (${half(cell.leave)})`;
      case "twoHalves":
        return `${half(cell.morning)}, ${half(cell.afternoon)}`;
      default:
        return t(`cells.${cell.kind}`);
    }
  };

  return { t, locale, time, leave, half, describe };
}

function MonthSection({
  month,
  timezone,
  holidaysMissing,
}: {
  month: AttendanceMonthView;
  timezone: string;
  holidaysMissing: boolean;
}) {
  const { t, locale, time, leave, half } = useCellText();
  const monthLabel = formatMonthLabel(`${month.days[0]!.date}`, locale);
  const headingId = `attendance-${month.year}-${month.month}`;

  return (
    <section aria-labelledby={headingId} className="grid gap-3">
      <h2 id={headingId} className="font-ui text-base font-semibold text-foreground">
        {monthLabel}
      </h2>

      <ChangeBanner
        month={month}
        monthLabel={monthLabel}
        timezone={timezone}
        holidaysMissing={holidaysMissing}
      />

      {month.members.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("table.empty", { month: monthLabel })}</p>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-lg)] border border-border bg-card">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{t("table.caption", { month: monthLabel })}</caption>
            <thead className="bg-secondary/60 text-left text-xs text-muted-foreground">
              <tr>
                <th
                  scope="col"
                  className="sticky left-0 z-10 min-w-28 bg-secondary px-3 py-2 font-medium"
                >
                  {t("table.date")}
                </th>
                {month.members.map((member) => {
                  const name = `${member.lastName} ${member.firstName}`.trim();
                  return (
                    <th key={member.memberId} scope="col" className="min-w-36 px-3 py-2">
                      <a
                        href={`/admin/people?q=${encodeURIComponent(name)}`}
                        title={t("table.openMember", { name })}
                        className="font-medium text-foreground underline-offset-2 hover:underline"
                      >
                        {name}
                      </a>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {month.days.map((day, dayIndex) => (
                <tr
                  key={day.date}
                  className={cn(
                    "border-t border-border",
                    day.weekend && "bg-muted/50 text-muted-foreground",
                    day.holiday && "bg-destructive/10",
                  )}
                >
                  <th
                    scope="row"
                    className={cn(
                      "sticky left-0 z-10 bg-card px-3 py-1.5 text-left font-normal whitespace-nowrap",
                      day.weekend && "bg-muted",
                      day.holiday && "bg-destructive/15",
                    )}
                  >
                    <span className="tabular-nums">
                      {formatDateLabel(day.date, locale, { style: "short" })}
                    </span>{" "}
                    <span className="text-muted-foreground">
                      {formatWeekdayLabel(day.date, locale)}
                    </span>
                    {day.holiday ? (
                      <span className="text-xs text-destructive"> · {t("cells.holiday")}</span>
                    ) : null}
                  </th>
                  {month.members.map((member) => {
                    const cell = member.cells[dayIndex]!;
                    return (
                      <td key={member.memberId} className="px-3 py-1.5 whitespace-nowrap">
                        {cell.kind === "work" ? (
                          <span className="tabular-nums">{time(cell.start, cell.end)}</span>
                        ) : cell.kind === "leave" ? (
                          <span className="font-medium">{leave(cell.leave)}</span>
                        ) : cell.kind === "halfLeave" ? (
                          <span>
                            <span className="tabular-nums">{time(cell.start, cell.end)}</span>{" "}
                            <span className="text-xs text-muted-foreground">
                              {half(cell.leave)}
                            </span>
                          </span>
                        ) : cell.kind === "twoHalves" ? (
                          <span className="font-medium">
                            {half(cell.morning)}, {half(cell.afternoon)}
                          </span>
                        ) : cell.kind === "off" ? (
                          <span className="text-muted-foreground">–</span>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-border-strong text-sm">
              {(
                [
                  ["table.hours", (m) => formatDecimalHours(m.totals.minutes, locale)],
                  ["table.vacationDays", (m) => formatDays(m.totals.vacationHalfDays, locale)],
                  ["table.sickDays", (m) => formatDays(m.totals.sickHalfDays, locale)],
                ] as const satisfies ReadonlyArray<
                  readonly [string, (member: AttendanceMonthView["members"][number]) => string]
                >
              ).map(([key, value]) => (
                <tr key={key} className="border-t border-border">
                  <th
                    scope="row"
                    className="sticky left-0 z-10 bg-card px-3 py-1.5 text-left font-medium"
                  >
                    {t(key)}
                  </th>
                  {month.members.map((member) => (
                    <td key={member.memberId} className="px-3 py-1.5 font-medium tabular-nums">
                      {value(member)}
                    </td>
                  ))}
                </tr>
              ))}
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

function formatDays(halfDays: number, locale: string) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(halfDays / 2);
}

function ChangeBanner({
  month,
  monthLabel,
  timezone,
  holidaysMissing,
}: {
  month: AttendanceMonthView;
  monthLabel: string;
  timezone: string;
  /** Holidays would read as workdays, so the month cannot be marked as seen. */
  holidaysMissing: boolean;
}) {
  const { t, locale, describe } = useCellText();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const acknowledged = month.acknowledged;

  const acknowledge = () =>
    startTransition(async () => {
      const result = await acknowledgeAttendanceMonthAction({
        year: month.year,
        month: month.month,
        hash: month.hash,
      });
      if (result.status === "success") {
        notify("success", t("changes.acknowledged", { month: monthLabel }));
      } else {
        const message = {
          stale: "changes.stale",
          holidaysUnavailable: "changes.holidaysUnavailable",
          error: "changes.failed",
        } as const;
        notify("error", t(message[result.status]));
      }
      router.refresh();
    });

  const seenButton = (
    <Button
      type="button"
      variant="soft"
      size="sm"
      icon={Eye}
      loading={pending}
      disabled={holidaysMissing}
      title={holidaysMissing ? t("changes.holidaysUnavailable") : undefined}
      onClick={acknowledge}
    >
      {t("changes.acknowledge")}
    </Button>
  );

  if (!acknowledged) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-secondary/40 px-4 py-3 text-sm">
        <p>{t("changes.never", { month: monthLabel })}</p>
        {seenButton}
      </div>
    );
  }

  const seen = {
    name: acknowledged.byName,
    date: formatDateTime(acknowledged.at, locale, { timeZone: timezone }),
  };

  if (!acknowledged.changed) {
    return <p className="text-xs text-muted-foreground">{t("changes.noChanges", seen)}</p>;
  }

  const shown = acknowledged.changes.slice(0, CHANGES_SHOWN);
  const rest = acknowledged.changes.length - shown.length;

  return (
    <div
      role="status"
      aria-label={t("changes.title", { month: monthLabel })}
      className="grid gap-2 rounded-[var(--radius-lg)] border border-warning/45 bg-warning-soft px-4 py-3 text-sm text-foreground"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-semibold">{t("changes.title", { month: monthLabel })}</p>
          <p className="text-xs text-muted-foreground">{t("changes.lastSeen", seen)}</p>
        </div>
        {seenButton}
      </div>
      <ul className="grid gap-0.5">
        {shown.map((change, index) => (
          <li key={`${change.memberId}-${change.type}-${index}`}>
            {change.type === "cell"
              ? t("changes.cell", {
                  name: change.name,
                  date: formatDateLabel(change.date, locale, { style: "short" }),
                  before: describe(change.before),
                  after: describe(change.after),
                })
              : t(change.type === "memberAdded" ? "changes.memberAdded" : "changes.memberRemoved", {
                  name: change.name,
                })}
          </li>
        ))}
        {rest > 0 ? <li>{t("changes.more", { count: rest })}</li> : null}
      </ul>
    </div>
  );
}
