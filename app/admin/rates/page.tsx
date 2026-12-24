import { getTranslations } from "next-intl/server";

import { amendmentRow, orderRow } from "@/app/admin/contracts/contract-rows";
import { AppShell } from "@/src/components/layout/AppShell";
import { getMemberPreferenceOptions } from "@/src/lib/member-preferences";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { listClientRatesForAdmin, readMonth } from "@/src/server/client-billing";
import { listAmendmentStatusForAdmin, listOrderStatusForAdmin } from "@/src/server/contracts";
import { listProjectsForAdmin } from "@/src/server/projects";
import { listAssignmentRatesForAdmin, listMemberRatesForAdmin } from "@/src/server/rates";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { AdminRatesTable } from "./AdminRatesTable";
import { ClientRatesSection, type ClientRateFilter } from "./ClientRatesSection";
import { ContractsSection } from "./ContractsSection";

export const dynamic = "force-dynamic";

type AdminRatesPageProps = {
  searchParams?: Promise<{ clientRates?: string | string[]; since?: string | string[] }>;
};

export default async function AdminRatesPage({ searchParams }: AdminRatesPageProps) {
  const { member: admin } = await requireAdminAppMember("/admin/rates");
  const t = await getTranslations("AdminRates");
  const { clientRates: requested, since } = (await searchParams) ?? {};
  const clientRateFilter: ClientRateFilter =
    requested === "missing" || requested === "stale" ? requested : "all";
  const today = getTodayIsoInTimezone(admin.timezone);
  const [rates, assignmentRates, projects, clientRates, orders, amendments] = await Promise.all([
    listMemberRatesForAdmin(),
    listAssignmentRatesForAdmin(),
    listProjectsForAdmin(),
    listClientRatesForAdmin(today, { since: readMonth(since) }),
    listOrderStatusForAdmin(today),
    listAmendmentStatusForAdmin(today),
  ]);
  const preferenceOptions = getMemberPreferenceOptions();
  const todayDate = new Date().toISOString().slice(0, 10);

  return (
    <AppShell
      current="rates"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[58.5rem] gap-6 px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-2">
          <p className="font-ui text-sm font-medium uppercase tracking-[0.18em] text-accent">
            {t("eyebrow")}
          </p>
          <h1 className="text-4xl font-semibold tracking-normal text-foreground">{t("title")}</h1>
          <p className="max-w-2xl text-base leading-7 text-muted-foreground">{t("subtitle")}</p>
        </div>

        <AdminRatesTable
          rows={rates}
          assignmentRates={assignmentRates}
          projects={projects}
          currencyOptions={preferenceOptions.currencies}
          todayDate={todayDate}
        />

        <ClientRatesSection
          key={clientRateFilter}
          rows={clientRates}
          currencyOptions={preferenceOptions.currencies}
          durationDisplayFormat={admin.durationDisplayFormat}
          initialFilter={clientRateFilter}
        />

        <ContractsSection
          kind="order"
          rows={orders.map(orderRow)}
          currencyOptions={preferenceOptions.currencies}
        />
        <ContractsSection
          kind="amendment"
          rows={amendments.map(amendmentRow)}
          currencyOptions={preferenceOptions.currencies}
        />
      </section>
    </AppShell>
  );
}
