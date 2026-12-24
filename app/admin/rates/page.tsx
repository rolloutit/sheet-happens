import { getTranslations } from "next-intl/server";

import { amendmentRow, orderRow } from "@/app/admin/contracts/contract-rows";
import { AppShell } from "@/src/components/layout/AppShell";
import { FormSection } from "@/src/components/ui/FormSection";
import { getMemberPreferenceOptions } from "@/src/lib/member-preferences";
import { ratesHref, ratesTabs, readRatesTab, type RatesTab } from "@/src/lib/rates-tabs";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
  type AppMember,
} from "@/src/server/auth/app-access";
import { listClientRatesForAdmin, readMonth } from "@/src/server/client-billing";
import { listAmendmentStatusForAdmin, listOrderStatusForAdmin } from "@/src/server/contracts";
import { listProjectsForAdmin } from "@/src/server/projects";
import { listAssignmentRatesForAdmin, listMemberRatesForAdmin } from "@/src/server/rates";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { AdminRatesTable } from "./AdminRatesTable";
import { ClientRatesSection, type ClientRateFilter } from "./ClientRatesSection";
import { ContractsSection } from "./ContractsSection";
import { RatesTabBar } from "./RatesTabBar";

export const dynamic = "force-dynamic";

type RatesSearchParams = {
  tab?: string | string[];
  clientRates?: string | string[];
  since?: string | string[];
};
type AdminRatesPageProps = { searchParams?: Promise<RatesSearchParams> };

export default async function AdminRatesPage({ searchParams }: AdminRatesPageProps) {
  const params = (await searchParams) ?? {};
  const tab = readRatesTab(params.tab);
  // With the tab, so that a link to one still opens it after signing in.
  const { member: admin } = await requireAdminAppMember(ratesHref(tab));
  const [t, tClientRates, tContracts] = await Promise.all([
    getTranslations("AdminRates"),
    getTranslations("ClientBilling.rates"),
    getTranslations("Contracts.list"),
  ]);
  const labels: Record<RatesTab, string> = {
    "hourly-rates": t("tabs.hourly-rates"),
    "client-rates": tClientRates("title"),
    orders: tContracts("title", { kind: "order" }),
    salaries: tContracts("title", { kind: "amendment" }),
  };

  return (
    <AppShell
      current="rates"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[58.5rem] gap-6 px-4 pb-4 pt-8 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-2">
          <p className="font-ui text-sm font-medium uppercase tracking-[0.18em] text-accent">
            {t("eyebrow")}
          </p>
          <h1 className="text-4xl font-semibold tracking-normal text-foreground">{t("title")}</h1>
          <p className="max-w-2xl text-base leading-7 text-muted-foreground">{t("subtitle")}</p>
        </div>
      </section>

      {/* Outside the sections, so that it spans the page and sticks to the very end of the list. */}
      <RatesTabBar
        label={t("tabs.label")}
        items={ratesTabs.map((id) => ({ id, label: labels[id], href: ratesHref(id) }))}
        current={tab}
      />

      {/* The scroll margin keeps a control that gets the focus clear of the header and the tab bar. */}
      <section className="mx-auto grid w-full max-w-[58.5rem] gap-6 px-4 pb-8 pt-6 sm:px-6 lg:px-8 lg:[&_:is(a,button,input,[tabindex])]:scroll-mt-32">
        <RatesTabContent tab={tab} params={params} admin={admin} />
      </section>
    </AppShell>
  );
}

/** Reads only the list that is open. The lists share no state, so each can stand alone. */
async function RatesTabContent({
  tab,
  params,
  admin,
}: {
  tab: RatesTab;
  params: RatesSearchParams;
  admin: Pick<AppMember, "timezone" | "durationDisplayFormat">;
}) {
  const today = getTodayIsoInTimezone(admin.timezone);
  const currencyOptions = getMemberPreferenceOptions().currencies;

  switch (tab) {
    case "hourly-rates": {
      const [t, rates, assignmentRates, projects] = await Promise.all([
        getTranslations("AdminRates.internal"),
        listMemberRatesForAdmin(),
        listAssignmentRatesForAdmin(),
        listProjectsForAdmin(),
      ]);
      return (
        <FormSection title={t("title")} description={t("description")}>
          <AdminRatesTable
            rows={rates}
            assignmentRates={assignmentRates}
            projects={projects}
            currencyOptions={currencyOptions}
            todayDate={new Date().toISOString().slice(0, 10)}
          />
        </FormSection>
      );
    }
    case "client-rates": {
      const { clientRates: requested, since } = params;
      const filter: ClientRateFilter =
        requested === "missing" || requested === "stale" ? requested : "all";
      return (
        <ClientRatesSection
          key={filter}
          rows={await listClientRatesForAdmin(today, { since: readMonth(since) })}
          currencyOptions={currencyOptions}
          durationDisplayFormat={admin.durationDisplayFormat}
          initialFilter={filter}
        />
      );
    }
    // The two contract lists are one component: without a key the search text of one stays in the other.
    case "orders":
      return (
        <ContractsSection
          key={tab}
          kind="order"
          rows={(await listOrderStatusForAdmin(today)).map(orderRow)}
          currencyOptions={currencyOptions}
        />
      );
    case "salaries":
      return (
        <ContractsSection
          key={tab}
          kind="amendment"
          rows={(await listAmendmentStatusForAdmin(today)).map(amendmentRow)}
          currencyOptions={currencyOptions}
        />
      );
  }
}
