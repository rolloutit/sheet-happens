import { cache } from "react";

import { getAppAccessState } from "@/src/server/auth/app-access";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";

import { listInactiveMembers } from "./inactive-members";

/**
 * Whether the shell marks People: an admin is signed in and at least one inactive member waits for
 * a decision. A snoozed member does not count. Request-cached, because the root layout and the
 * People page both ask.
 *
 * The root layout awaits this on every page, so a failed query costs the badge and not the page.
 */
export const getShellAttention = cache(async function getShellAttention() {
  const access = await getAppAccessState();
  if (access.status !== "active" || access.member.role !== "ADMIN") return { people: false };

  try {
    const members = await listInactiveMembers({
      today: getTodayIsoInTimezone(access.member.timezone),
    });
    return { people: members.some((member) => !member.snoozedUntil) };
  } catch (error) {
    console.error("[shell] inactive member check failed", error);
    return { people: false };
  }
});
