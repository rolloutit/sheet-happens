import type { DurationDisplayFormat } from "@/src/lib/formatting";
import type { MarginReport as MarginReportData } from "@/src/server/margin";

export type MarginReportProps = {
  report: MarginReportData;
  durationDisplayFormat: DurationDisplayFormat;
  /** Where missing client rates are entered. */
  clientRatesHref: string;
  /** Where the contribution and the exchange rates are entered, on the same page. */
  settingsHref: string;
};
