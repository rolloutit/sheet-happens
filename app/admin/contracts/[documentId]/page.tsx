import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { AppShell } from "@/src/components/layout/AppShell";
import { PageIntro } from "@/src/components/layout/PageIntro";
import { Badge } from "@/src/components/ui/Badge";
import { isTerminationKind } from "@/src/lib/contracts";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { ContractError, getContractForEditing } from "@/src/server/contracts";
import { listRoute, subjectName } from "../contract-rows";
import { ContractEditorClient } from "./ContractEditorClient";

export const dynamic = "force-dynamic";

type ContractPageProps = { params: Promise<{ documentId: string }> };

export default async function ContractPage({ params }: ContractPageProps) {
  const { documentId } = await params;
  const { member: admin } = await requireAdminAppMember(`/admin/contracts/${documentId}`);
  if (!z.uuid().safeParse(documentId).success) notFound();

  const t = await getTranslations("Contracts");
  const contract = await getContractForEditing(documentId).catch((error: unknown) => {
    if (error instanceof ContractError && error.code === "not_found") notFound();
    throw error;
  });

  return (
    <AppShell
      current={isTerminationKind(contract.kind) ? "people" : "rates"}
      pageHeading="body"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[58.5rem] gap-6 px-4 py-8 sm:px-6 lg:px-8">
        <div className="grid justify-items-start gap-2">
          <Link
            href={listRoute(contract)}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            {t("editor.back", { kind: contract.kind })}
          </Link>
          <PageIntro
            eyebrow={t("editor.eyebrow", { kind: contract.kind })}
            title={t("editor.title", { subject: subjectName(contract) })}
            description={
              <span className="flex flex-wrap items-center gap-2">
                <span>{contract.reference}</span>
                <Badge
                  tone={
                    contract.status === "SIGNED"
                      ? "success"
                      : contract.status === "DOWNLOADED"
                        ? "info"
                        : "neutral"
                  }
                >
                  {t(`manage.statuses.${contract.status}`)}
                </Badge>
              </span>
            }
          />
        </div>

        {/* A finished document is another screen: remounted, so nothing of the draft is left in it. */}
        <ContractEditorClient
          key={`${contract.id}:${contract.status}`}
          initialContract={contract}
        />
      </section>
    </AppShell>
  );
}
