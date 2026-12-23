import { UserX } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { AppShell } from "@/src/components/layout/AppShell";
import { AttentionBadge } from "@/src/components/ui/AttentionBadge";
import { Button } from "@/src/components/ui/Button";
import { SectionHead } from "@/src/components/ui/SectionHead";
import { getMemberPreferenceOptions } from "@/src/lib/member-preferences";
import { idSearchParam } from "@/src/lib/search-params";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import {
  getPersonForAdmin,
  listPeopleForAdmin,
  type PeopleListSearchParams,
} from "@/src/server/users";
import { getShellAttention } from "@/src/server/users/shell-attention";
import { AdminPeopleTable } from "./AdminPeopleTable";
import { InviteMemberButton } from "./InviteMemberButton";
import { MEMBER_PARAM } from "./invite-overlay";

export const dynamic = "force-dynamic";

type AdminPeoplePageProps = {
  searchParams?: Promise<PeopleListSearchParams>;
};

export default async function AdminPeoplePage({ searchParams }: AdminPeoplePageProps) {
  const { member: admin } = await requireAdminAppMember("/admin/people");
  const t = await getTranslations("AdminPeople");
  const resolvedSearchParams = (await searchParams) ?? {};
  const linkedMemberId = idSearchParam(resolvedSearchParams[MEMBER_PARAM]);
  const [people, linkedMember, attention] = await Promise.all([
    listPeopleForAdmin(resolvedSearchParams),
    linkedMemberId ? getPersonForAdmin(linkedMemberId) : null,
    getShellAttention(),
  ]);
  const preferenceOptions = getMemberPreferenceOptions();
  // The admin's own calendar day: a UTC date is yesterday in Budapest until 1–2 a.m., and it seeds
  // the first working day of an invited employee.
  const todayDate = getTodayIsoInTimezone(admin.timezone);

  return (
    <AppShell
      current="people"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[92rem] gap-6 px-4 py-8 sm:px-6 lg:px-8">
        <SectionHead
          eyebrow={t("eyebrow")}
          title={t("title")}
          subtitle={t("subtitle")}
          actions={
            <>
              <div className="grid min-w-48 grid-cols-2 gap-2 rounded-[var(--radius-lg)] border border-border bg-card/70 p-3 text-center">
                <div>
                  <p className="text-2xl font-semibold text-foreground">
                    {people.stats.totalMembers}
                  </p>
                  <p className="font-ui text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                    {t("stats.members")}
                  </p>
                </div>
                <div>
                  <p className="text-2xl font-semibold text-accent">
                    {people.stats.invitedMembers}
                  </p>
                  <p className="font-ui text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                    {t("stats.invited")}
                  </p>
                </div>
              </div>
              <Button asChild variant="soft" icon={UserX}>
                <Link href="/admin/people/inactive">
                  {t("inactive.title")}
                  {attention.people ? <AttentionBadge label={t("inactive.attention")} /> : null}
                </Link>
              </Button>
              <InviteMemberButton />
            </>
          }
        />

        <AdminPeopleTable
          result={people}
          linkedMember={linkedMember}
          currentMemberId={admin.id}
          preferenceOptions={preferenceOptions}
          todayDate={todayDate}
        />
      </section>
    </AppShell>
  );
}
