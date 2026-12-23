/*
 * What was exported or sent. Sick-note sends are left out: no page lists them, and their subject
 * would say on the row what they are.
 */
import { z } from "zod";

import { formatDateRangeLabel, formatList } from "@/src/lib/formatting";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking";

import { withParams } from "../links";
import type { ListSearchProvider } from "../types";
import { monthLabel, monthWords, typeWords } from "../words";
import { adminOnly } from "./directory";

const day = z.iso.date();
/** The part of `ReportPdfExportFilters` that says which report it was. */
const reportFilters = z.object({
  period: z.string(),
  anchor: day,
  periodStart: day,
  periodEnd: day,
  projectIds: z.array(z.string()).default([]),
  projectGroupIds: z.array(z.string()).default([]),
  memberIds: z.array(z.string()).default([]),
  billing: z.string().default("all"),
});

/** No page lists the exported PDFs, so a row opens the report they were made from. */
export const reportExports: ListSearchProvider = {
  type: "report-export",
  isAvailable: adminOnly,
  async load({ locale }, db) {
    const records = await db.reportExport.findMany({
      select: { id: true, title: true, view: true, filters: true, createdAt: true },
    });

    return records.flatMap((record) => {
      const parsed = reportFilters.safeParse(record.filters);
      if (!parsed.success) return [];
      const { data: filters } = parsed;
      const params = new URLSearchParams({
        period: filters.period,
        view: record.view,
        anchor: filters.anchor,
        start: filters.periodStart,
        end: filters.periodEnd,
        billing: filters.billing,
      });
      for (const id of filters.projectIds) params.append("project", id);
      for (const id of filters.projectGroupIds) params.append("group", id);
      for (const id of filters.memberIds) params.append("member", id);

      return {
        id: record.id,
        title: record.title,
        subtitle: formatDateRangeLabel(filters.periodStart, filters.periodEnd, locale),
        href: `/admin/reports?${params}`,
        words: [
          typeWords.reportExport,
          ...monthWords(parseDateOnly(filters.periodStart), parseDateOnly(filters.periodEnd)),
        ],
        date: formatDateOnly(record.createdAt),
      };
    });
  },
};

/** Opens the attendance page on the sent months, where the log of that year's sends is. */
export const attendanceExports: ListSearchProvider = {
  type: "attendance-export",
  isAvailable: adminOnly,
  async load({ locale }, db) {
    const records = await db.attendanceExport.findMany({
      select: {
        id: true,
        year: true,
        months: true,
        subject: true,
        recipients: true,
        cc: true,
        createdAt: true,
      },
    });

    return records.map(({ id, year, months, subject, recipients, cc, createdAt }) => {
      const starts = months.map((month) => new Date(Date.UTC(year, month - 1, 1)));

      return {
        id,
        title: subject,
        subtitle: formatList(
          starts.map((start) => monthLabel(formatDateOnly(start), locale)),
          locale,
        ),
        href: withParams("/admin/attendance", { year: String(year), months: months.join(",") }),
        words: [
          typeWords.accountantExport,
          ...recipients,
          ...cc,
          ...starts.flatMap((start) => monthWords(start)),
        ],
        date: formatDateOnly(createdAt),
      };
    });
  },
};
