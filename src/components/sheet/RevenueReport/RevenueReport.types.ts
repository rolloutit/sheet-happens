import type { DurationDisplayFormat } from "@/src/lib/formatting";
import type { RevenueReport as RevenueReportData } from "@/src/server/client-billing";

export type RevenueReportProps = {
  report: RevenueReportData;
  durationDisplayFormat: DurationDisplayFormat;
  /** Where missing client rates are entered. */
  ratesHref: string;
};
