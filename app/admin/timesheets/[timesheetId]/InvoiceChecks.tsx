import { AlertTriangle, CheckCircle2, CircleHelp, type LucideIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";

import { Button } from "@/src/components/ui/Button";
import { Skeleton } from "@/src/components/ui/Skeleton";
import { ratesHref } from "@/src/lib/rates-tabs";
import {
  getInvoiceChecksForAdmin,
  type InvoiceFactStatus,
  type InvoicePartyChecks,
} from "@/src/server/invoices";
import { confirmContractorDetailsAction } from "../actions";
import { formatMonthLabel } from "../formatting";

type Fact = { label: string; status: InvoiceFactStatus };

const ICONS = {
  found: { icon: CheckCircle2, className: "text-success" },
  missing: { icon: AlertTriangle, className: "text-warning" },
  unknown: { icon: CircleHelp, className: "text-muted-foreground" },
} satisfies Record<InvoiceFactStatus, { icon: LucideIcon; className: string }>;

/** What the app found in the PDF. It advises the admin and never decides for them. */
export async function InvoiceChecks({
  invoiceId,
  timesheetId,
}: {
  invoiceId: string;
  timesheetId: string;
}) {
  const [checks, t, locale] = await Promise.all([
    getInvoiceChecksForAdmin(invoiceId),
    getTranslations("AdminTimesheets.invoice.checks"),
    getLocale(),
  ]);
  if (!checks) return null;

  const { text, pictures, unconfirmedSeller, sameNumber } = checks;
  const isUnknown = (party?: InvoicePartyChecks) =>
    party ? Object.values(party).includes("unknown") : false;
  const partyFacts = (party: InvoicePartyChecks): Fact[] => [
    { label: t("facts.name"), status: party.name },
    { label: t("facts.address"), status: party.address },
    { label: t("facts.taxNumber"), status: party.taxNumber },
  ];
  const groups = [
    ...(text
      ? [
          { title: t("groups.buyer"), facts: partyFacts(text.buyer) },
          { title: t("groups.seller"), facts: partyFacts(text.seller) },
        ]
      : []),
    {
      title: t("groups.invoice"),
      facts: [
        ...(text
          ? [
              { label: t("facts.invoiceNumber"), status: text.invoiceNumber },
              { label: t("facts.issueDate"), status: text.issueDate },
              { label: t("facts.performanceDate"), status: text.performanceDate },
              { label: t("facts.service"), status: text.service },
              { label: t("facts.hours"), status: text.hours },
              { label: t("facts.hourlyRate"), status: text.hourlyRate },
              { label: t("facts.amount"), status: text.amount },
            ]
          : []),
        {
          label: t("facts.unique"),
          status: sameNumber.length > 0 ? "missing" : "found",
        } satisfies Fact,
      ],
    },
  ];
  const facts = groups.flatMap((group) => group.facts);
  const problems = facts.filter((fact) => fact.status === "missing").length;
  const unknown = facts.filter((fact) => fact.status === "unknown").length;

  return (
    <Panel title={t("title")}>
      <p className="text-sm text-foreground">
        {problems > 0
          ? t("summary.problems", { count: problems })
          : text && unknown === 0
            ? t("summary.clear")
            : t("summary.incomplete")}
      </p>
      {text ? null : <p className="text-sm text-warning">{t("noText")}</p>}
      {text && pictures !== "none" ? (
        <p className="text-sm text-warning">{t(`pictures.${pictures}`)}</p>
      ) : null}

      {text?.isLumpSum ? <p className="text-sm text-warning">{t("lumpSum")}</p> : null}

      <div className="grid gap-4 md:grid-cols-3">
        {groups.map((group) => (
          <div key={group.title} className="grid content-start gap-2">
            <h4 className="font-ui text-sm font-semibold text-foreground">{group.title}</h4>
            <ul className="grid gap-1.5 text-sm">
              {group.facts.map(({ label, status }) => {
                const { icon: Icon, className } = ICONS[status];
                return (
                  <li key={label} className="flex items-start gap-2">
                    <Icon className={`mt-0.5 size-4 shrink-0 ${className}`} aria-hidden="true" />
                    <span>
                      {label}: <span className={className}>{t(`status.${status}`)}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      {sameNumber.length > 0 ? (
        <ul className="grid gap-1 text-sm text-warning">
          {sameNumber.map((other, index) => (
            <li key={`${other.timesheetId}-${index}`}>
              {t.rich(other.sameContractor ? "usedBySame" : "usedByOther", {
                name: other.contractorName,
                month: formatMonthLabel(other.periodStart, locale),
                link: (chunks) => (
                  <Link
                    href={`/admin/timesheets/${other.timesheetId}` as Route}
                    className="font-semibold underline underline-offset-2"
                  >
                    {chunks}
                  </Link>
                ),
              })}
            </li>
          ))}
        </ul>
      ) : null}

      {unconfirmedSeller ? (
        <form
          action={confirmContractorDetailsAction}
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-warning/45 bg-warning-soft px-4 py-3 text-sm"
        >
          <input type="hidden" name="timesheetId" value={timesheetId} />
          <input type="hidden" name="memberId" value={unconfirmedSeller.memberId} />
          <div className="min-w-0">
            <p>{t("unconfirmed.text")}</p>
            <p className="mt-1 font-semibold break-words">
              {[unconfirmedSeller.name, unconfirmedSeller.address, unconfirmedSeller.taxNumber]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <Button type="submit" variant="soft" size="sm">
            {t("unconfirmed.confirm")}
          </Button>
        </form>
      ) : null}
      {isUnknown(text?.buyer) ? (
        <p className="text-sm text-warning">
          {t.rich("fillInBuyer", { link: linkTo("/settings?section=company" as Route) })}
        </p>
      ) : null}
      {isUnknown(text?.seller) ? (
        <p className="text-xs leading-5 text-muted-foreground">
          {t.rich("fillInSeller", { link: linkTo(ratesHref("orders")) })}
        </p>
      ) : null}
      <p className="text-xs leading-5 text-muted-foreground">{t("limits")}</p>
    </Panel>
  );
}

function linkTo(href: Route) {
  return function TextLink(chunks: ReactNode) {
    return (
      <Link href={href} className="font-semibold underline underline-offset-2">
        {chunks}
      </Link>
    );
  };
}

export async function InvoiceChecksLoading() {
  const t = await getTranslations("AdminTimesheets.invoice.checks");
  return (
    <Panel title={t("title")}>
      <div role="status" className="grid gap-3">
        <span className="sr-only">{t("loading")}</span>
        <Skeleton className="h-5 w-64 max-w-full" />
        <Skeleton className="h-24" />
      </div>
    </Panel>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="grid gap-3 rounded-[var(--radius-lg)] border border-border bg-card/70 p-4"
    >
      <h3 className="font-ui text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}
