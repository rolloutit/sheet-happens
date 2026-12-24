import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { Button } from "@/src/components/ui/Button";

/** The same for an unknown, an archived and an anonymized member, so it says nothing about them. */
export default function PersonNotFound() {
  const t = useTranslations("PersonPage.notFound");

  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center justify-items-center gap-4 px-4 text-center">
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">{t("title")}</h1>
      <p className="text-sm leading-6 text-muted-foreground">{t("body")}</p>
      <Button asChild variant="soft">
        <Link href="/admin/people">
          <ArrowLeft className="size-4" aria-hidden="true" />
          {t("back")}
        </Link>
      </Button>
    </main>
  );
}
