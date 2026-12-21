"use client";

import { Download } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { Badge } from "@/src/components/ui/Badge";
import { formatDateTime, formatMonthName } from "@/src/lib/formatting";

export type AttendanceExportView = {
  id: string;
  year: number;
  months: number[];
  recipients: string[];
  cc: string[];
  subject: string;
  status: "PENDING" | "SENT" | "FAILED" | "UNRESOLVED";
  error: string | null;
  sentByName: string;
  createdAt: string;
  finishedAt: string | null;
};

const STATUS_TONE = {
  PENDING: "warning",
  SENT: "success",
  FAILED: "danger",
  UNRESOLVED: "danger",
} as const;

/** Every send of the year, with the workbook that went out (or failed to). */
export function AttendanceExportLog({
  year,
  exports,
  timezone,
}: {
  year: number;
  exports: AttendanceExportView[];
  timezone: string;
}) {
  const t = useTranslations("Attendance.exports");
  const locale = useLocale();

  return (
    <section aria-labelledby="attendance-exports" className="grid gap-3">
      <h2 id="attendance-exports" className="font-ui text-base font-semibold text-foreground">
        {t("title", { year })}
      </h2>
      {exports.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty", { year })}</p>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-lg)] border border-border bg-card">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{t("caption", { year })}</caption>
            <thead className="bg-secondary/60 text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("when")}
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("months")}
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("recipients")}
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("sentBy")}
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("status")}
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  <span className="sr-only">{t("file")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {exports.map((row) => {
                const months = row.months
                  .map((month) =>
                    formatMonthName(`${row.year}-${String(month).padStart(2, "0")}-01`, locale, {
                      style: "long",
                    }),
                  )
                  .join(", ");
                return (
                  <tr key={row.id} className="border-t border-border align-top">
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                      {formatDateTime(row.finishedAt ?? row.createdAt, locale, {
                        timeZone: timezone,
                      })}
                    </td>
                    <td className="px-3 py-2">{months}</td>
                    <td className="px-3 py-2 break-all">
                      {row.recipients.join(", ")}
                      {row.cc.length > 0 ? (
                        <span className="block text-xs text-muted-foreground">
                          {t("ccList", { cc: row.cc.join(", ") })}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">{row.sentByName}</td>
                    <td className="px-3 py-2">
                      <Badge tone={STATUS_TONE[row.status]}>{t(`statuses.${row.status}`)}</Badge>
                      {row.error ? (
                        <span className="mt-1 block max-w-xs text-xs text-destructive">
                          {row.error}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <a
                        href={`/api/admin/attendance/exports/${row.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium underline-offset-2 hover:underline"
                      >
                        <Download className="size-3.5" aria-hidden="true" />
                        {t("download", { months })}
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
