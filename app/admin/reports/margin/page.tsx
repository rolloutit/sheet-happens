import { getTranslations } from "next-intl/server";

import { AppShell } from "@/src/components/layout/AppShell";
import { MarginReport } from "@/src/components/sheet/MarginReport";
import { SectionHead } from "@/src/components/ui/SectionHead";
import { ratesHref } from "@/src/lib/rates-tabs";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import {
  parseRevenueSearchParams,
  revenuePresets,
  type RevenueSearchParams,
} from "@/src/server/client-billing";
import { getMarginReport, listEmployerContributions } from "@/src/server/margin";
import { listReportFilterOptions } from "@/src/server/reports";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { ReportTabs } from "../ReportTabs";
import { RevenueFilters } from "../revenue/RevenueFilters";
import { MarginSettings } from "./MarginSettings";

export const dynamic = "force-dynamic";

type MarginPageProps = { searchParams: Promise<RevenueSearchParams> };

export default async function MarginPage({ searchParams }: MarginPageProps) {
  const { member: admin } = await requireAdminAppMember("/admin/reports/margin");
  const today = getTodayIsoInTimezone(admin.timezone);
  const filters = parseRevenueSearchParams(await searchParams, today);
  const [t, report, contributions, options] = await Promise.all([
    getTranslations("MarginReport"),
    getMarginReport(filters, today),
    listEmployerContributions(),
    listReportFilterOptions(),
  ]);

  return (
    <AppShell
      current="reports"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[73.75rem] gap-4 px-4 py-8 sm:px-6 lg:px-8">
        <SectionHead eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")} />
        <ReportTabs current="margin" />
        <RevenueFilters
          path="/admin/reports/margin"
          {...filters}
          options={options}
          presets={revenuePresets(today)}
        />
        <MarginReport
          report={report}
          durationDisplayFormat={admin.durationDisplayFormat}
          clientRatesHref={ratesHref("client-rates", {
            clientRates: "missing",
            since: filters.from,
          })}
          settingsHref="#margin-settings"
        />
        <MarginSettings
          // The fields keep what is typed, so another period has to build them again.
          key={[
            ...[filters.from, filters.to],
            ...report.exchangeRates.map((rate) => rate.month + rate.currencyCode),
          ].join()}
          contributions={contributions}
          exchangeRates={report.exchangeRates}
          defaultMonth={filters.from}
        />
      </section>
    </AppShell>
  );
}
