import { getTranslations } from "next-intl/server";

import { AppShell } from "@/src/components/layout/AppShell";
import { RevenueReport } from "@/src/components/sheet/RevenueReport";
import { SectionHead } from "@/src/components/ui/SectionHead";
import { ratesHref } from "@/src/lib/rates-tabs";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import {
  getRevenueReport,
  parseRevenueSearchParams,
  revenuePresets,
  type RevenueSearchParams,
} from "@/src/server/client-billing";
import { listReportFilterOptions } from "@/src/server/reports";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { ReportTabs } from "../ReportTabs";
import { RevenueFilters } from "./RevenueFilters";

export const dynamic = "force-dynamic";

type RevenuePageProps = { searchParams: Promise<RevenueSearchParams> };

export default async function RevenuePage({ searchParams }: RevenuePageProps) {
  const { member: admin } = await requireAdminAppMember("/admin/reports/revenue");
  const today = getTodayIsoInTimezone(admin.timezone);
  const filters = parseRevenueSearchParams(await searchParams, today);
  const presets = revenuePresets(today);
  const [t, report, options] = await Promise.all([
    getTranslations("RevenueReport"),
    getRevenueReport(filters),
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
        <ReportTabs current="revenue" />
        <RevenueFilters
          path="/admin/reports/revenue"
          {...filters}
          options={options}
          presets={presets}
        />
        <RevenueReport
          report={report}
          durationDisplayFormat={admin.durationDisplayFormat}
          ratesHref={ratesHref("client-rates", {
            clientRates: "missing",
            since: filters.from,
          })}
        />
      </section>
    </AppShell>
  );
}
