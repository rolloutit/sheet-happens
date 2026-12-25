import { useTranslations } from "next-intl";

import { LinkTabs } from "@/src/components/ui/LinkTabs";
import {
  QUICK_INVOICES_PATH,
  QUICK_PAIRING_PATH,
  QUICK_PAYSLIPS_PATH,
  QUICK_PREVIEW_PATH,
} from "@/src/lib/quick-routes";

/** What a month looks like in QUiCK, what is missing there, and which project and person is which. */
export function QuickTabs({
  current,
}: {
  current: "preview" | "payslips" | "invoices" | "pairing";
}) {
  const t = useTranslations("QuickSplit.tabs");

  return (
    <LinkTabs
      label={t("label")}
      items={[
        { id: "preview", label: t("preview"), href: QUICK_PREVIEW_PATH },
        { id: "payslips", label: t("payslips"), href: QUICK_PAYSLIPS_PATH },
        { id: "invoices", label: t("invoices"), href: QUICK_INVOICES_PATH },
        { id: "pairing", label: t("pairing"), href: QUICK_PAIRING_PATH },
      ]}
      current={current}
    />
  );
}
