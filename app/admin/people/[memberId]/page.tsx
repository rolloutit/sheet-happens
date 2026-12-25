import { notFound } from "next/navigation";

import { AppShell } from "@/src/components/layout/AppShell";
import { personHref } from "@/src/lib/person-links";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";
import { getPersonOverviewForAdmin } from "@/src/server/users/person-overview";
import { PersonOverviewView } from "./PersonOverviewView";

export const dynamic = "force-dynamic";

type PersonPageProps = { params: Promise<{ memberId: string }> };

/** Everything about one member, to read and to go on from. Design: docs/person-page.md. */
export default async function PersonPage({ params }: PersonPageProps) {
  const { memberId } = await params;
  // Before any lookup, so that nobody else learns whether there is such a member.
  const { member: admin } = await requireAdminAppMember(personHref(memberId));
  const today = getTodayIsoInTimezone(admin.timezone);
  const overview = await getPersonOverviewForAdmin(memberId, { today });
  if (!overview) notFound();

  return (
    <AppShell
      current="people"
      pageHeading="body"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <PersonOverviewView overview={overview} durationFormat={admin.durationDisplayFormat} />
    </AppShell>
  );
}
