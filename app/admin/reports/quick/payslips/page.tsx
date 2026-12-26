import { getTranslations } from "next-intl/server";
import { Suspense } from "react";

import { AppShell } from "@/src/components/layout/AppShell";
import { PageIntro } from "@/src/components/layout/PageIntro";
import { QuickPayslips } from "@/src/components/sheet/QuickPayslips";
import { ReportLoading } from "@/src/components/sheet/ReportLoading";
import type { DurationDisplayFormat } from "@/src/lib/formatting";
import {
  lastFinishedMonth,
  parseQuickMonth,
  QUICK_PAIRING_PATH,
  QUICK_PAYSLIPS_PATH,
} from "@/src/lib/quick-routes";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getQuickPayslips } from "@/src/server/quick";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { ReportTabs } from "../../ReportTabs";
import { approveQuickPayslipAction, getQuickPayslipSplitAction } from "../actions";
import { QuickMonthPicker } from "../QuickMonthPicker";
import { QuickTabs } from "../QuickTabs";

export const dynamic = "force-dynamic";

type QuickPayslipsPageProps = { searchParams: Promise<{ month?: string | string[] }> };

export default async function QuickPayslipsPage({ searchParams }: QuickPayslipsPageProps) {
  const { member: admin } = await requireAdminAppMember(QUICK_PAYSLIPS_PATH);
  const today = getTodayIsoInTimezone(admin.timezone);
  const month = parseQuickMonth((await searchParams).month, today);
  const t = await getTranslations("QuickSplit");

  return (
    <AppShell
      current="reports"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[73.75rem] gap-4 px-4 py-8 sm:px-6 lg:px-8">
        <PageIntro description={t("payslips.subtitle")} />
        <ReportTabs current="quick" />
        <QuickTabs current="payslips" />
        <QuickMonthPicker path={QUICK_PAYSLIPS_PATH} month={month} max={lastFinishedMonth(today)} />
        <Suspense key={month} fallback={<ReportLoading label={t("loading")} />}>
          <Payslips
            month={month}
            timezone={admin.timezone}
            durationDisplayFormat={admin.durationDisplayFormat}
          />
        </Suspense>
      </section>
    </AppShell>
  );
}

/** Waits for QUiCK, which can take seconds, so the page around it is there before that. */
async function Payslips({
  month,
  timezone,
  durationDisplayFormat,
}: {
  month: string;
  timezone: string;
  durationDisplayFormat: DurationDisplayFormat;
}) {
  return (
    <QuickPayslips
      report={await getQuickPayslips(month)}
      timezone={timezone}
      durationDisplayFormat={durationDisplayFormat}
      pairingHref={QUICK_PAIRING_PATH}
      onSplit={getQuickPayslipSplitAction}
      onApprove={approveQuickPayslipAction}
    />
  );
}
