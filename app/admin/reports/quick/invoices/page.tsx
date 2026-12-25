import { getTranslations } from "next-intl/server";

import { AppShell } from "@/src/components/layout/AppShell";
import { PageIntro } from "@/src/components/layout/PageIntro";
import { QuickMissingInvoices } from "@/src/components/sheet/QuickMissingInvoices";
import { QUICK_INVOICES_PATH, QUICK_PAIRING_PATH } from "@/src/lib/quick-routes";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getQuickMissingInvoices } from "@/src/server/quick";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { ReportTabs } from "../../ReportTabs";
import { decideQuickSuspectAction, sendQuickInvoiceAction } from "../actions";
import { QuickTabs } from "../QuickTabs";

export const dynamic = "force-dynamic";

export default async function QuickInvoicesPage() {
  const { member: admin } = await requireAdminAppMember(QUICK_INVOICES_PATH);
  const [t, report] = await Promise.all([
    getTranslations("QuickSplit"),
    getQuickMissingInvoices(getTodayIsoInTimezone(admin.timezone)),
  ]);

  return (
    <AppShell
      current="reports"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[73.75rem] gap-4 px-4 py-8 sm:px-6 lg:px-8">
        <PageIntro description={t("invoices.subtitle")} />
        <ReportTabs current="quick" />
        <QuickTabs current="invoices" />
        <QuickMissingInvoices
          report={report}
          timezone={admin.timezone}
          pairingHref={QUICK_PAIRING_PATH}
          onSend={sendQuickInvoiceAction}
          onDecide={decideQuickSuspectAction}
        />
      </section>
    </AppShell>
  );
}
