import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CheckCircle2, Download, FileWarning, Stethoscope } from "lucide-react";

import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { formatDateRangeLabel } from "@/src/lib/formatting";
import { cn } from "@/src/lib/utils";
import type { PayrollSettingsValue } from "@/src/server/attendance/payroll-settings";
import { draftSickNoteEmail, sickNoteSendBlockers, type SickNoteMonth } from "@/src/server/leave";
import { SendSickNotesDialog } from "./SendSickNotesDialog";

/** How many sick leaves without a note the panel names before it links to the full list. */
const MISSING_PREVIEW_LIMIT = 5;

/**
 * "Orvosi igazolások": for last month and this one, which sick leaves still miss their note, the
 * month's notes as a zip, and the send to the accountant. Last month leads, because at the start
 * of a month that is the one payroll is waiting for.
 */
export async function SickNotesPanel({
  months,
  settings,
  locale,
}: {
  months: SickNoteMonth[];
  settings: PayrollSettingsValue;
  locale: string;
}) {
  const t = await getTranslations("Dashboard.admin.sickNotes");
  const missingTotal = months.reduce((sum, month) => sum + month.missingCount, 0);

  return (
    <section
      aria-labelledby="sick-notes-title"
      className="overflow-hidden rounded-[var(--radius-lg)] border border-border bg-card/85 shadow-panel"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-5">
        <div className="grid gap-2">
          <h2
            id="sick-notes-title"
            className="flex items-center gap-2 font-ui text-[11px] font-bold uppercase tracking-[0.16em] text-accent"
          >
            <Stethoscope className="size-4" aria-hidden="true" />
            {t("title")}
          </h2>
          <p className="max-w-[44rem] text-sm leading-6 text-muted-foreground">
            {t("description")}
          </p>
        </div>
        {missingTotal > 0 ? (
          <Badge tone="warning">{t("missingBadge", { count: missingTotal })}</Badge>
        ) : null}
      </div>
      <div className="grid divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        {months.map((month, index) => (
          <SickNoteMonthBlock
            key={month.monthValue}
            month={month}
            settings={settings}
            locale={locale}
            current={index === months.length - 1}
            t={t}
          />
        ))}
      </div>
    </section>
  );
}

function SickNoteMonthBlock({
  month,
  settings,
  locale,
  current,
  t,
}: {
  month: SickNoteMonth;
  settings: PayrollSettingsValue;
  locale: string;
  current: boolean;
  t: Awaited<ReturnType<typeof getTranslations>>;
}) {
  const monthLabel = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(month.year, month.month - 1, 1)));
  const headingId = `sick-notes-${month.monthValue}`;
  const missing = month.rows.filter((row) => !row.note);
  const draft = draftSickNoteEmail({ month, settings });
  const blockers = sickNoteSendBlockers({
    settings,
    noteCount: month.withNoteCount,
    totalBytes: month.totalBytes,
  });
  const leaveListHref = `/admin/leave?month=${month.monthValue}&type=SICK&hr=all` as Route;
  const last = month.lastExport;

  return (
    <section aria-labelledby={headingId} className="grid content-start gap-4 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} className="font-display text-lg font-semibold capitalize">
          {monthLabel}
        </h3>
        <Badge tone="neutral">{current ? t("currentMonth") : t("previousMonth")}</Badge>
      </div>

      {month.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-2 text-center">
            <Stat label={t("stats.leaves")} value={month.rows.length} />
            <Stat label={t("stats.withNote")} value={month.withNoteCount} />
            <Stat
              label={t("stats.missing")}
              value={month.missingCount}
              warn={month.missingCount > 0}
            />
          </dl>

          {missing.length > 0 ? (
            <div className="grid gap-2">
              <p className="flex items-center gap-1.5 text-sm font-semibold">
                <FileWarning className="size-4 text-warning" aria-hidden="true" />
                {t("missingTitle")}
              </p>
              <ul className="grid gap-1 text-sm" aria-label={t("missingTitle")}>
                {missing.slice(0, MISSING_PREVIEW_LIMIT).map((row) => (
                  <li key={row.leaveId} className="flex flex-wrap justify-between gap-x-3">
                    <span className="font-medium text-foreground">{row.memberName}</span>
                    <span className="text-muted-foreground">
                      {formatDateRangeLabel(row.startDate, row.endDate, locale)}
                    </span>
                  </li>
                ))}
              </ul>
              {missing.length > MISSING_PREVIEW_LIMIT ? (
                <Link
                  href={leaveListHref}
                  className="text-sm text-accent underline-offset-4 hover:underline"
                >
                  {t("moreMissing", { count: missing.length - MISSING_PREVIEW_LIMIT })}
                </Link>
              ) : null}
            </div>
          ) : (
            <p className="flex items-center gap-1.5 text-sm text-settled">
              <CheckCircle2 className="size-4" aria-hidden="true" />
              {t("allIn")}
            </p>
          )}

          <p className="text-xs leading-5 text-muted-foreground">
            {last
              ? t(`lastExport.${last.status}`, {
                  date: new Intl.DateTimeFormat(locale, {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                    timeZone: "Europe/Budapest",
                  }).format(last.finishedAt ?? last.createdAt),
                  name: last.sentByName,
                  count: last.noteCount,
                })
              : t("lastExport.never")}
            {last?.status === "SENT" && month.unsentCount > 0
              ? ` ${t("unsentSince", { count: month.unsentCount })}`
              : null}
          </p>

          <div className="flex flex-wrap items-start gap-2">
            {month.withNoteCount > 0 ? (
              <Button asChild variant="soft" size="sm">
                <a href={`/api/admin/sick-notes?month=${month.monthValue}`} download>
                  <Download aria-hidden="true" />
                  {t("downloadZip", { count: month.withNoteCount })}
                </a>
              </Button>
            ) : null}
            <SendSickNotesDialog
              draft={{
                month: month.monthValue,
                monthLabel,
                hash: month.notesHash,
                recipients: settings.accountantEmails,
                cc: settings.ccEmails,
                subject: draft.subject,
                body: draft.body,
                attachmentMode: settings.sickNoteAttachmentMode,
                noteCount: month.withNoteCount,
                missingCount: month.missingCount,
                blockers,
              }}
            />
            <Link
              href={leaveListHref}
              className="inline-flex h-9 items-center px-2 text-sm text-accent underline-offset-4 hover:underline"
            >
              {t("openList")}
            </Link>
          </div>
        </>
      )}
    </section>
  );
}

function Stat({ label, value, warn = false }: { label: string; value: number; warn?: boolean }) {
  return (
    <div
      className={cn(
        "grid gap-0.5 rounded-[var(--radius-md)] border px-2 py-2",
        warn ? "border-warning/45 bg-warning-soft" : "border-border bg-secondary/50",
      )}
    >
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("font-display text-xl font-semibold", warn && "text-warning")}>{value}</dd>
    </div>
  );
}
