import { useTranslations } from "next-intl";

import { LinkTabs } from "@/src/components/ui/LinkTabs";

const tabs = [
  { id: "hours", href: "/admin/reports" },
  { id: "revenue", href: "/admin/reports/revenue" },
  { id: "margin", href: "/admin/reports/margin" },
  { id: "quick", href: "/admin/reports/quick" },
] as const;

/** The reports: the time that was tracked, what the clients pay for it, what is left of that,
 * and how the cost is booked. */
export function ReportTabs({ current }: { current: (typeof tabs)[number]["id"] }) {
  const t = useTranslations("RevenueReport.tabs");

  return (
    <LinkTabs
      label={t("label")}
      items={tabs.map((tab) => ({ ...tab, label: t(tab.id) }))}
      current={current}
    />
  );
}
