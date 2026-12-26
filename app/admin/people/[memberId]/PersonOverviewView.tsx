import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  Edit3,
  FileX2,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { LeaveKindBadge } from "@/src/components/sheet/LeaveKindBadge";
import { StatusPill } from "@/src/components/sheet/StatusPill";
import { Avatar } from "@/src/components/ui/Avatar";
import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { Card } from "@/src/components/ui/Card";
import {
  formatDateLabel,
  formatDateRangeLabel,
  formatDecimalHours,
  formatHoursWithUnit,
  formatList,
  formatMoney,
  formatMonthLabel,
  formatRate,
  type DurationDisplayFormat,
} from "@/src/lib/formatting";
import { personLinks } from "@/src/lib/person-links";
import { projectColorValues } from "@/src/lib/project-colors";
import { ratesHref } from "@/src/lib/rates-tabs";
import { cn } from "@/src/lib/utils";
import type {
  PersonAttention,
  PersonLeave,
  PersonOverview,
  PersonPay,
  PersonProject,
} from "@/src/server/users/person-overview";
import type { TimesheetPreviewStatus } from "@/src/server/timesheets";

type PersonOverviewViewProps = { overview: PersonOverview; durationFormat: DurationDisplayFormat };

const stateTones = {
  active: "success",
  inactive: "neutral",
  invited: "info",
  locked: "warning",
} as const;

export function PersonOverviewView({ overview, durationFormat }: PersonOverviewViewProps) {
  const { person, payslips, timesheets, leave } = overview;
  // The pages of rates and leave, and the edit drawer, do not know an archived member.
  const isArchived = person.state === "locked";

  return (
    <div className="mx-auto grid w-full max-w-[72rem] gap-6 px-4 py-8 sm:px-6 lg:px-8">
      <PersonHeader overview={overview} />
      {isArchived && overview.attention.length === 0 ? null : (
        <AttentionSection memberId={person.id} items={overview.attention} />
      )}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <HoursSection overview={overview} durationFormat={durationFormat} />
        <ProjectsSection projects={overview.projects} />
        <PaySection memberId={person.id} pay={overview.pay} linked={!isArchived} />
        {timesheets ? <TimesheetsSection memberId={person.id} timesheets={timesheets} /> : null}
        {payslips ? <PayslipsSection memberId={person.id} payslips={payslips} /> : null}
        {leave ? <LeaveSection memberId={person.id} leave={leave} linked={!isArchived} /> : null}
      </div>
    </div>
  );
}

function PersonHeader({ overview: { person, schedule } }: { overview: PersonOverview }) {
  const t = useTranslations("PersonPage");
  const people = useTranslations("AdminPeople");
  const presets = useTranslations("WorkSchedule.presets");
  const locale = useLocale();
  const profile = (value: "EMPLOYEE" | "CONTRACTOR") =>
    people(value === "EMPLOYEE" ? "profiles.employee" : "profiles.contractor");
  const isArchived = person.state === "locked";

  return (
    <header className="grid justify-items-start gap-4">
      <Link
        href="/admin/people"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t("back")}
      </Link>
      {isArchived ? <ArchivedNotice archivedOn={person.archivedOn} /> : null}
      <div className="flex w-full flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-4">
          <Avatar name={person.name} size="lg" />
          <div className="grid min-w-0 gap-2">
            <h1 className="text-2xl font-semibold tracking-tight break-words text-foreground sm:text-3xl">
              {person.name}
            </h1>
            <p className="text-sm break-all text-muted-foreground">{person.email}</p>
            <div className="flex flex-wrap gap-2">
              <Badge tone="info">{profile(person.profileValue)}</Badge>
              <Badge tone={person.roleValue === "ADMIN" ? "warning" : "neutral"}>
                {people(person.roleValue === "ADMIN" ? "roles.admin" : "roles.member")}
              </Badge>
              <Badge tone={stateTones[person.state]}>{people(`states.${person.state}`)}</Badge>
            </div>
            {!isArchived && person.scheduledProfileValue && person.scheduledProfileValidFrom ? (
              <p className="text-sm text-muted-foreground">
                {people("table.scheduledProfile", {
                  profile: profile(person.scheduledProfileValue),
                  validFrom: formatDateLabel(person.scheduledProfileValidFrom, locale),
                })}
              </p>
            ) : null}
            {schedule ? (
              <p className="text-sm text-muted-foreground">{presets(schedule.preset)}</p>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* Their paper can still be missing after they have been archived. */}
          {person.profileValue === "EMPLOYEE" && !person.anonymized ? (
            <Button asChild variant="ghost">
              <Link href={personLinks.termination(person.id)}>
                <FileX2 className="size-4" aria-hidden="true" />
                {t("termination")}
              </Link>
            </Button>
          ) : null}
          {isArchived ? null : (
            <Button asChild variant="soft">
              <Link href={personLinks.edit(person.id)}>
                <Edit3 className="size-4" aria-hidden="true" />
                {t("edit")}
              </Link>
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}

function ArchivedNotice({ archivedOn }: { archivedOn?: string }) {
  const t = useTranslations("PersonPage.archived");
  const locale = useLocale();

  return (
    <section aria-labelledby="person-archived" className="w-full">
      <Card variant="warning" className="flex items-start gap-4">
        <Archive className="mt-1 size-7 shrink-0 text-warning" aria-hidden="true" />
        <div className="grid min-w-0 justify-items-start gap-1">
          <h2 id="person-archived" className="text-xl font-semibold text-foreground">
            {t("title")}
          </h2>
          {archivedOn ? (
            <p className="text-sm font-medium text-foreground">
              {t("since", { date: formatDateLabel(archivedOn, locale) })}
            </p>
          ) : null}
          <p className="text-sm text-muted-foreground">{t("body")}</p>
          <TextLink href={"/admin/people?state=locked" as Route}>{t("restore")}</TextLink>
        </div>
      </Card>
    </section>
  );
}

function AttentionSection({ memberId, items }: { memberId: string; items: PersonAttention[] }) {
  const t = useTranslations("PersonPage.attention");
  const describe = useAttention(memberId);

  if (items.length === 0) {
    return (
      <section aria-label={t("title")} className="flex items-center gap-2 text-sm text-success">
        <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
        <p>{t("none")}</p>
      </section>
    );
  }

  return (
    <section aria-labelledby="person-attention">
      <Card variant="warning">
        <h2
          id="person-attention"
          className="flex items-center gap-2 text-base font-semibold text-foreground"
        >
          <AlertTriangle className="size-4 text-warning" aria-hidden="true" />
          {t("title")}
        </h2>
        <ul className="mt-3 grid gap-2">
          {items.map((item) => {
            const { text, href } = describe(item);
            return (
              <li key={text}>
                <TextLink href={href}>{text}</TextLink>
              </li>
            );
          })}
        </ul>
      </Card>
    </section>
  );
}

function useAttention(memberId: string) {
  const t = useTranslations("PersonPage.attention");
  const locale = useLocale();
  const month = (value: string) => formatMonthLabel(value, locale);

  return (item: PersonAttention): { text: string; href: Route } => {
    switch (item.kind) {
      case "timesheet":
        return {
          text: t(`timesheet.${item.step}`, { month: month(item.month) }),
          href: `/admin/timesheets/${item.timesheetId}` as Route,
        };
      case "timesheet-missing":
        return {
          text: t("timesheetMissing", { month: month(item.month) }),
          href: personLinks.timesheets(memberId),
        };
      case "payslip-missing":
        return {
          text: t("payslipMissing", { month: month(item.month) }),
          href: personLinks.payslips(memberId),
        };
      case "week-missing":
        return {
          text: t("weekMissing", {
            week: formatDateRangeLabel(item.weekStart, item.weekEnd, locale),
            projects: formatList(item.projectNames, locale),
          }),
          href: personLinks.report(memberId, `${item.weekStart.slice(0, 7)}-01`),
        };
      case "sick-note-missing":
        return {
          text: t("sickNoteMissing", { count: item.count }),
          href: personLinks.leave(memberId),
        };
      case "leave-pending":
        return {
          text: t("leavePending", { count: item.count }),
          href: personLinks.leave(memberId),
        };
      case "allowance-unset":
        return {
          text: t("allowanceUnset", { year: String(item.year) }),
          href: personLinks.leave(memberId),
        };
      case "schedule-review":
        return { text: t("scheduleReview"), href: personLinks.edit(memberId) };
      case "rate-missing":
        return { text: t("rateMissing"), href: personLinks.rates(memberId) };
      case "orders":
        return {
          text: t("orders", { count: item.count }),
          href: ratesHref("orders"),
        };
      case "amendment":
        return {
          text: t(`amendment.${item.problem}`, {
            date: formatDateLabel(item.effectiveFrom, locale),
          }),
          href: ratesHref("salaries"),
        };
    }
  };
}

function HoursSection({ overview: { person, months }, durationFormat }: PersonOverviewViewProps) {
  const t = useTranslations("PersonPage.hours");
  const locale = useLocale();
  const hours = (minutes: number) => formatHoursWithUnit(minutes, locale, durationFormat);

  return (
    <Section id="hours" title={t("title")}>
      <div className="grid gap-5 sm:grid-cols-2">
        {months.map((month) => {
          const label = formatMonthLabel(month.month, locale);
          return (
            <div key={month.month} className="grid content-start gap-2">
              <h3 className="font-ui text-sm font-medium text-muted-foreground">{label}</h3>
              <p className="text-2xl font-semibold tabular-nums text-foreground">
                {hours(month.trackedMinutes + month.declaredMinutes)}
              </p>
              {month.declaredMinutes > 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("declared", { hours: hours(month.declaredMinutes) })}
                </p>
              ) : null}
              {month.projects.length > 0 ? (
                <ul className="grid gap-1 text-sm">
                  {month.projects.map((project) => (
                    <li key={project.projectId} className="flex justify-between gap-3">
                      <span className="min-w-0 break-words text-muted-foreground">
                        {project.name}
                      </span>
                      <span className="shrink-0 tabular-nums text-foreground">
                        {hours(project.minutes)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <TextLink href={personLinks.report(person.id, month.month)}>
                {t("report", { month: label })}
              </TextLink>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function ProjectsSection({ projects }: { projects: PersonProject[] }) {
  const t = useTranslations("PersonPage.projects");
  const locale = useLocale();
  const date = (value: string) => formatDateLabel(value, locale);

  return (
    <Section id="projects" title={t("title")}>
      {projects.length === 0 ? (
        <Empty>{t("empty")}</Empty>
      ) : (
        <Rows>
          {projects.map((project) => (
            <Row
              key={project.assignmentId}
              muted={project.state === "ended"}
              title={
                <Link
                  href={`/admin/projects?project=${project.projectId}` as Route}
                  className="inline-flex items-center gap-2 underline-offset-4 hover:underline"
                >
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: projectColorValues[project.colorToken] }}
                    aria-hidden="true"
                  />
                  {project.name}
                </Link>
              }
              meta={
                project.validTo
                  ? formatDateRangeLabel(project.validFrom, project.validTo, locale)
                  : t("since", { date: date(project.validFrom) })
              }
              trailing={
                <>
                  {project.isInternal ? <Badge>{t("internal")}</Badge> : null}
                  {project.projectArchived ? (
                    <Badge>{t("archived")}</Badge>
                  ) : project.state !== "current" ? (
                    <Badge tone={project.state === "upcoming" ? "info" : "neutral"}>
                      {t(project.state)}
                    </Badge>
                  ) : null}
                </>
              }
            />
          ))}
        </Rows>
      )}
    </Section>
  );
}

type PaySectionProps = { memberId: string; pay: PersonOverview["pay"]; linked: boolean };

function PaySection({ memberId, pay, linked }: PaySectionProps) {
  const t = useTranslations("PersonPage.pay");
  const missing = <span className="text-warning">{t("missing")}</span>;

  return (
    <Section
      id="pay"
      title={t("title")}
      link={linked ? [personLinks.rates(memberId), t("link")] : undefined}
    >
      <Rows>
        <PayRow title={t("central")} pay={pay} fallback={missing} />
        {pay.projects.map((project) => (
          <PayRow
            key={project.assignmentId}
            title={project.name}
            pay={project}
            fallback={t("centralApplies")}
          />
        ))}
      </Rows>
    </Section>
  );
}

function PayRow({ title, pay, fallback }: { title: string; pay: PersonPay; fallback: ReactNode }) {
  const t = useTranslations("PersonPage.pay");
  const locale = useLocale();
  const date = (value: string) => formatDateLabel(value, locale);
  const { current, next } = pay;

  return (
    <Row
      title={title}
      meta={
        <>
          {current ? <p>{t("since", { date: date(current.validFrom) })}</p> : null}
          {next ? (
            <p>
              {t("next", {
                date: date(next.validFrom),
                rate: formatRate(next.hourlyRate, next.currencyCode, locale),
              })}
            </p>
          ) : null}
        </>
      }
      trailing={
        <span className="text-sm font-semibold tabular-nums text-foreground">
          {current ? formatRate(current.hourlyRate, current.currencyCode, locale) : fallback}
        </span>
      }
    />
  );
}

function LeaveSection({
  memberId,
  leave: { allowance, upcoming, past },
  linked,
}: {
  memberId: string;
  linked: boolean;
  leave: NonNullable<PersonOverview["leave"]>;
}) {
  const t = useTranslations("PersonPage.leave");
  const labels = useTranslations("Leave.allowance");
  const locale = useLocale();
  const days = (halfDays: number | null) =>
    halfDays === null
      ? labels("notSetShort")
      : t("days", { count: new Intl.NumberFormat(locale).format(halfDays / 2) });

  return (
    <Section
      id="leave"
      title={t("title")}
      link={linked ? [personLinks.leave(memberId), t("link")] : undefined}
    >
      {allowance ? (
        <div className="grid gap-2">
          <h3 className="font-ui text-sm font-medium text-muted-foreground">
            {t("allowance", { year: String(allowance.year) })}
          </h3>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Figure label={labels("total")} value={days(allowance.allowanceHalfDays)} />
            <Figure label={labels("used")} value={days(allowance.usedHalfDays)} />
            <Figure label={labels("planned")} value={days(allowance.plannedHalfDays)} />
            {allowance.remainingHalfDays === null ? null : (
              <Figure label={labels("remaining")} value={days(allowance.remainingHalfDays)} />
            )}
          </dl>
          {allowance.holidaysUnknown ? (
            <p className="text-sm text-muted-foreground">{labels("holidaysUnknown")}</p>
          ) : null}
        </div>
      ) : null}
      <LeaveList title={t("upcoming")} empty={t("upcomingEmpty")} leaves={upcoming} />
      <LeaveList title={t("past")} empty={t("pastEmpty")} leaves={past} />
    </Section>
  );
}

function LeaveList({
  title,
  empty,
  leaves,
}: {
  title: string;
  empty: string;
  leaves: PersonLeave[];
}) {
  const t = useTranslations("Leave");
  const page = useTranslations("PersonPage.leave");
  const locale = useLocale();

  return (
    <div className="grid gap-1">
      <h3 className="font-ui text-sm font-medium text-muted-foreground">{title}</h3>
      {leaves.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <Rows>
          {leaves.map((leave) => (
            <Row
              key={leave.id}
              title={formatDateRangeLabel(leave.startDate, leave.endDate, locale)}
              meta={
                <>
                  <p>
                    {leave.dayPart === "FULL"
                      ? t("workdays", { count: leave.workdays })
                      : t(`dayParts.${leave.dayPart}`)}
                  </p>
                  {leave.note ? (
                    <p className="break-words whitespace-pre-line text-foreground">{leave.note}</p>
                  ) : null}
                </>
              }
              trailing={
                <>
                  {leave.noteMissing ? <Badge tone="warning">{page("noteMissing")}</Badge> : null}
                  <LeaveKindBadge kind={leave.kind} label={t(`kinds.${leave.kind}`)} />
                </>
              }
            />
          ))}
        </Rows>
      )}
    </div>
  );
}

function TimesheetsSection({
  memberId,
  timesheets: { rows, total },
}: {
  memberId: string;
  timesheets: NonNullable<PersonOverview["timesheets"]>;
}) {
  const t = useTranslations("PersonPage.timesheets");
  const labels = useTranslations("Timesheets");
  const locale = useLocale();

  return (
    <Section
      id="timesheets"
      title={t("title")}
      link={[personLinks.timesheets(memberId), t("link", { count: total })]}
    >
      {rows.length === 0 ? (
        <Empty>{t("empty")}</Empty>
      ) : (
        <Rows>
          {rows.map((row) => {
            const status = row.status.toLowerCase() as TimesheetPreviewStatus;
            return (
              <Row
                key={row.id}
                title={
                  <Link
                    href={`/admin/timesheets/${row.id}` as Route}
                    className="underline-offset-4 hover:underline"
                  >
                    {formatMonthLabel(row.periodStart, locale)}
                  </Link>
                }
                meta={
                  <>
                    {/* Beside an amount, hours are decimal whatever the admin prefers elsewhere. */}
                    <p>
                      {formatDecimalHours(row.totalMinutes, locale)}
                      {" · "}
                      {formatMoney(row.totalAmount, row.currencyCode, locale, { display: "code" })}
                    </p>
                    {row.invoice ? (
                      <p className="break-words">
                        {t("invoice", {
                          number: row.invoice.number,
                          status: labels(`invoice.status.${row.invoice.status.toLowerCase()}`),
                        })}
                      </p>
                    ) : null}
                  </>
                }
                trailing={<StatusPill status={status} label={labels(`status.${status}`)} />}
              />
            );
          })}
        </Rows>
      )}
    </Section>
  );
}

function PayslipsSection({
  memberId,
  payslips: { months, total },
}: {
  memberId: string;
  payslips: NonNullable<PersonOverview["payslips"]>;
}) {
  const t = useTranslations("PersonPage.payslips");
  const locale = useLocale();

  return (
    <Section
      id="payslips"
      title={t("title")}
      link={[personLinks.payslips(memberId), t("link", { count: total })]}
    >
      {months.length === 0 ? (
        <Empty>{t("empty")}</Empty>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {months.map(({ id, month }) => (
            <li key={id}>
              {/* The list of that month, never the PDF: opening one is written to the audit log. */}
              <Link
                href={`${personLinks.payslips(memberId)}&month=${month.slice(0, 7)}` as Route}
                className="inline-flex rounded-[var(--radius-pill)] border border-border bg-secondary px-3 py-1.5 text-sm text-foreground transition hover:border-border-strong"
              >
                {formatMonthLabel(month, locale)}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Section({
  id,
  title,
  link,
  children,
}: {
  id: string;
  title: string;
  link?: [href: Route, label: string];
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`person-${id}`} className="min-w-0">
      <Card density="md" className="grid gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id={`person-${id}`} className="text-base font-semibold text-foreground">
            {title}
          </h2>
          {link ? <TextLink href={link[0]}>{link[1]}</TextLink> : null}
        </div>
        {children}
      </Card>
    </section>
  );
}

function Rows({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-border">{children}</ul>;
}

function Row({
  title,
  meta,
  trailing,
  muted = false,
}: {
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  muted?: boolean;
}) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <div
          className={cn(
            "text-sm font-medium break-words",
            muted ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {title}
        </div>
        {meta ? <div className="mt-0.5 text-sm text-muted-foreground">{meta}</div> : null}
      </div>
      {trailing ? <div className="flex flex-wrap items-center gap-2">{trailing}</div> : null}
    </li>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

function TextLink({ href, children }: { href: Route; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-1 text-sm font-medium text-accent underline-offset-4 hover:underline"
    >
      {children}
      <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
    </Link>
  );
}
