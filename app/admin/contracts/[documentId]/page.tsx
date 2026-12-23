import type { Route } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { AppShell } from "@/src/components/layout/AppShell";
import { Badge } from "@/src/components/ui/Badge";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { ContractError, getOrderForEditing } from "@/src/server/contracts";
import { OrderEditorClient } from "./OrderEditorClient";

export const dynamic = "force-dynamic";

type OrderPageProps = { params: Promise<{ documentId: string }> };

export default async function OrderPage({ params }: OrderPageProps) {
  const { documentId } = await params;
  const { member: admin } = await requireAdminAppMember("/admin/rates");
  if (!z.uuid().safeParse(documentId).success) notFound();

  const t = await getTranslations("Contracts");
  const order = await getOrderForEditing(documentId).catch((error: unknown) => {
    if (error instanceof ContractError && error.code === "not_found") notFound();
    throw error;
  });

  return (
    <AppShell
      current="rates"
      role="admin"
      profile={mapMemberToShellProfile(admin)}
      user={mapMemberToShellUser(admin)}
    >
      <section className="mx-auto grid w-full max-w-[58.5rem] gap-6 px-4 py-8 sm:px-6 lg:px-8">
        <div className="grid justify-items-start gap-2">
          <Link
            href={"/admin/rates#orders" as Route}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            {t("editor.back")}
          </Link>
          <p className="font-ui text-sm font-medium uppercase tracking-[0.18em] text-accent">
            {t("editor.eyebrow")}
          </p>
          <h1 className="text-3xl font-semibold tracking-normal text-foreground">
            {t("editor.title", { name: order.memberName, project: order.projectName })}
          </h1>
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>{order.reference}</span>
            <Badge
              tone={
                order.status === "SIGNED"
                  ? "success"
                  : order.status === "DOWNLOADED"
                    ? "info"
                    : "neutral"
              }
            >
              {t(`manage.statuses.${order.status}`)}
            </Badge>
          </p>
        </div>

        {/* A finished order is another screen: remounted, so nothing of the draft is left in it. */}
        <OrderEditorClient key={`${order.id}:${order.status}`} initialOrder={order} />
      </section>
    </AppShell>
  );
}
