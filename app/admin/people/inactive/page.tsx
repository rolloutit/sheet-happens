import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { AppShell } from "@/src/components/layout/AppShell";
import { Button } from "@/src/components/ui/Button";
import { SectionHead } from "@/src/components/ui/SectionHead";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";
import {
  listInactiveMembers,
  listMembersDueForAnonymization,
  RETENTION_YEARS,
} from "@/src/server/users";
import { InactiveMembersClient } from "./InactiveMembersClient";

export const dynamic = "force-dynamic";

/**
 * Where the monthly digest leads: archive the people nobody has seen for a year, or snooze them, and
 * anonymize the archived ones whose retention period is over.
 */
export default async function InactiveMembersPage() {
  const { member: admin } = await requireAdminAppMember("/admin/people/inactive");
  const today = getTodayIsoInTimezone(admin.timezone);
  const [t, members, anonymizable] = await Promise.all([
    getTranslations("AdminPeople"),
    listInactiveMembers({ today }),
    listMembersDueForAnonymization({ today }),
  ]);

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
          title={t("inactive.title")}
          subtitle={t("inactive.subtitle")}
          actions={
            <Button asChild variant="ghost" icon={ArrowLeft}>
              <Link href="/admin/people">{t("inactive.back")}</Link>
            </Button>
          }
        />
        <InactiveMembersClient
          members={members}
          anonymizable={anonymizable}
          retentionYears={RETENTION_YEARS}
        />
      </section>
    </AppShell>
  );
}
