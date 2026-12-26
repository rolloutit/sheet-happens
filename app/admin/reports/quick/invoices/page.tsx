import { getTranslations } from "next-intl/server";
import { Suspense } from "react";

import { AppShell } from "@/src/components/layout/AppShell";
import { PageIntro } from "@/src/components/layout/PageIntro";
import { QuickMissingInvoices } from "@/src/components/sheet/QuickMissingInvoices";
import { ReportLoading } from "@/src/components/sheet/ReportLoading";
import { QUICK_INVOICES_PATH, QUICK_PAIRING_PATH } from "@/src/lib/quick-routes";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getQuickMissingInvoices } from "@/src/server/quick";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { ReportTabs } from "../../ReportTabs";
import {
  correctQuickInvoiceNumberAction,
  decideQuickSuspectAction,
  sendQuickInvoiceAction,
  suggestQuickInvoiceNumbersAction,
} from "../actions";
import { QuickTabs } from "../QuickTabs";

export const dynamic = "force-dynamic";

export default async function QuickInvoicesPage() {
  const { member: admin } = await requireAdminAppMember(QUICK_INVOICES_PATH);
  const t = await getTranslations("QuickSplit");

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
        <Suspense fallback={<ReportLoading label={t("loading")} />}>
          <MissingInvoices timezone={admin.timezone} />
        </Suspense>
      </section>
    </AppShell>
  );
}

/** Waits for QUiCK, which can take seconds, so the page around it is there before that. */
async function MissingInvoices({ timezone }: { timezone: string }) {
  return (
    <QuickMissingInvoices
      report={await getQuickMissingInvoices(getTodayIsoInTimezone(timezone))}
      timezone={timezone}
      pairingHref={QUICK_PAIRING_PATH}
      onSend={sendQuickInvoiceAction}
      onDecide={decideQuickSuspectAction}
      onSuggestNumbers={suggestQuickInvoiceNumbersAction}
      onCorrectNumber={correctQuickInvoiceNumberAction}
    />
  );
}
