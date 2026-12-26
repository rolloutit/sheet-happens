import { ArrowLeft } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { AppShell } from "@/src/components/layout/AppShell";
import { PageIntro } from "@/src/components/layout/PageIntro";
import { personHref, personLinks } from "@/src/lib/person-links";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { ContractError, getTerminationForm } from "@/src/server/contracts";
import { getAllowanceSummaries } from "@/src/server/leave";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";
import { TerminationClient } from "./TerminationClient";

export const dynamic = "force-dynamic";

type TerminationPageProps = { params: Promise<{ memberId: string }> };

/** The papers that end an employment. What the law asks of them: docs/employment-termination.md. */
export default async function TerminationPage({ params }: TerminationPageProps) {
  const { memberId } = await params;
  // Before any lookup, so that nobody else learns whether there is such a member.
  const { member: admin } = await requireAdminAppMember(personLinks.termination(memberId));
  if (!z.uuid().safeParse(memberId).success) notFound();

  const today = getTodayIsoInTimezone(admin.timezone);
  const [t, form, [allowance]] = await Promise.all([
    getTranslations("Termination"),
    getTerminationForm(memberId).catch((error: unknown) => {
      if (error instanceof ContractError) notFound();
      throw error;
    }),
    getAllowanceSummaries({ memberIds: [memberId], year: Number(today.slice(0, 4)), today }),
  ]);
  // Somebody anonymized has no page of their own any more, only the papers that are kept.
  const kept = form.details === null;
  const remaining = allowance?.remainingHalfDays ?? null;

  return (
    <AppShell
      current="people"
      pageHeading="body"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[58.5rem] gap-6 px-4 py-8 sm:px-6 lg:px-8">
        <div className="grid justify-items-start gap-2">
          <Link
            href={kept ? ("/admin/people?state=locked" as Route) : personHref(memberId)}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            {t(kept ? "backToPeople" : "back")}
          </Link>
          <PageIntro
            title={t("title", { name: form.memberName })}
            description={t(kept ? "kept" : "intro")}
          />
        </div>
        <TerminationClient
          // Another draft is another form: nothing of the one before may stay in it.
          key={`${form.draft?.id}:${form.draft?.revision}`}
          form={form}
          today={today}
          remainingLeaveDays={remaining !== null && remaining >= 0 ? remaining / 2 : null}
        />
      </section>
    </AppShell>
  );
}
