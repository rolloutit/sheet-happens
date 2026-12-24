import { useTranslations } from "next-intl";
import Link from "next/link";

const tabs = [
  { id: "hours", href: "/admin/reports" },
  { id: "revenue", href: "/admin/reports/revenue" },
  { id: "margin", href: "/admin/reports/margin" },
] as const;

/** The reports: the time that was tracked, what the clients pay for it, and what is left of that. */
export function ReportTabs({ current }: { current: (typeof tabs)[number]["id"] }) {
  const t = useTranslations("RevenueReport.tabs");

  return (
    <nav
      aria-label={t("label")}
      className="inline-flex justify-self-start rounded-[var(--radius-pill)] bg-secondary p-1"
    >
      {tabs.map(({ id, href }) => (
        <Link
          key={id}
          href={href}
          aria-current={id === current ? "page" : undefined}
          className={`inline-flex h-9 items-center rounded-[var(--radius-pill)] px-4 font-body text-sm font-semibold transition ${
            id === current
              ? "bg-primary text-primary-foreground shadow-soft"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {t(id)}
        </Link>
      ))}
    </nav>
  );
}
