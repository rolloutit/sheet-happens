import { getTranslations } from "next-intl/server";

import { AppShell } from "@/src/components/layout/AppShell";
import { PageIntro } from "@/src/components/layout/PageIntro";
import { QuickSplitPreview } from "@/src/components/sheet/QuickSplitPreview";
import {
  lastFinishedMonth,
  parseQuickMonth,
  QUICK_PAIRING_PATH,
  QUICK_PREVIEW_PATH,
} from "@/src/lib/quick-routes";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getQuickPreview } from "@/src/server/quick";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { ReportTabs } from "../ReportTabs";
import { QuickMonthPicker } from "./QuickMonthPicker";
import { QuickTabs } from "./QuickTabs";

export const dynamic = "force-dynamic";

type QuickPageProps = { searchParams: Promise<{ month?: string | string[] }> };

export default async function QuickPage({ searchParams }: QuickPageProps) {
  const { member: admin } = await requireAdminAppMember(QUICK_PREVIEW_PATH);
  const today = getTodayIsoInTimezone(admin.timezone);
  const month = parseQuickMonth((await searchParams).month, today);
  const [t, preview] = await Promise.all([getTranslations("QuickSplit"), getQuickPreview(month)]);

  return (
    <AppShell
      current="reports"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[73.75rem] gap-4 px-4 py-8 sm:px-6 lg:px-8">
        <PageIntro description={t("subtitle")} />
        <ReportTabs current="quick" />
        <QuickTabs current="preview" />
        <QuickMonthPicker path={QUICK_PREVIEW_PATH} month={month} max={lastFinishedMonth(today)} />
        <QuickSplitPreview
          key={month}
          preview={preview}
          durationDisplayFormat={admin.durationDisplayFormat}
          pairingHref={QUICK_PAIRING_PATH}
        />
      </section>
    </AppShell>
  );
}
