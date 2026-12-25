import { getTranslations } from "next-intl/server";

import { AppShell } from "@/src/components/layout/AppShell";
import { PageIntro } from "@/src/components/layout/PageIntro";
import { QUICK_PAIRING_PATH } from "@/src/lib/quick-routes";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getQuickPairing } from "@/src/server/quick";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { ReportTabs } from "../../ReportTabs";
import { QuickTabs } from "../QuickTabs";
import { QuickPairingForm } from "./QuickPairingForm";

export const dynamic = "force-dynamic";

export default async function QuickPairingPage() {
  const { member: admin } = await requireAdminAppMember(QUICK_PAIRING_PATH);
  const [t, pairing] = await Promise.all([
    getTranslations("QuickSplit"),
    getQuickPairing(getTodayIsoInTimezone(admin.timezone)),
  ]);

  return (
    <AppShell
      current="reports"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[73.75rem] gap-4 px-4 py-8 sm:px-6 lg:px-8">
        <PageIntro description={t("pairing.subtitle")} />
        <ReportTabs current="quick" />
        <QuickTabs current="pairing" />
        <QuickPairingForm pairing={pairing} timezone={admin.timezone} />
      </section>
    </AppShell>
  );
}
