"use client";

import { Archive, BellOff, BellRing, UserX } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { DataTable } from "@/src/components/ui/Table";
import type { TableColumn } from "@/src/components/ui/Table";
import { formatDateLabel } from "@/src/lib/formatting";
import type { AnonymizationDueMember, InactiveMember } from "@/src/server/users";
import { anonymizeMemberAction } from "../actions";
import type { AdminPeopleActionState } from "../actions.types";
import { AnonymizeMemberDialog } from "../AnonymizeMemberDialog";
import { ArchiveMemberDialog } from "../ArchiveMemberDialog";
import { archiveInactiveMemberAction, setInactivitySnoozeAction } from "./actions";

const stateLabels = {
  ACTIVE: "states.active",
  INACTIVE: "states.inactive",
  INVITED: "states.invited",
  DELETED: "states.locked",
} as const;

const recordLabels = {
  hours: "inactive.records.hours",
  timesheet: "inactive.records.timesheet",
  payslip: "inactive.records.payslip",
  invoice: "inactive.records.invoice",
  leave: "inactive.records.leave",
  employment: "inactive.records.employment",
} as const;

export function InactiveMembersClient({
  members,
  anonymizable,
  retentionYears,
}: {
  members: InactiveMember[];
  anonymizable: AnonymizationDueMember[];
  retentionYears: number;
}) {
  const t = useTranslations("AdminPeople");
  const locale = useLocale();
  const [result, setResult] = useState<AdminPeopleActionState | null>(null);
  const [archiving, setArchiving] = useState<InactiveMember | null>(null);
  const [anonymizing, setAnonymizing] = useState<AnonymizationDueMember | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const waiting = members.filter((member) => !member.snoozedUntil);
  const snoozed = members.filter((member) => member.snoozedUntil);
  const date = (value: string) => formatDateLabel(value, locale);

  function run(key: string, action: () => Promise<AdminPeopleActionState>) {
    setPendingKey(key);
    setResult(null);
    startTransition(async () => {
      try {
        setResult(await action());
      } finally {
        setPendingKey(null);
        setArchiving(null);
        setAnonymizing(null);
      }
    });
  }

  const columns: TableColumn<InactiveMember>[] = [
    {
      id: "person",
      header: t("inactive.columns.person"),
      mobileLabel: null,
      cell: (member) => (
        <div>
          <p className="font-ui text-sm font-semibold text-foreground">{member.name}</p>
          <p className="text-xs text-muted-foreground">{member.email}</p>
        </div>
      ),
    },
    {
      id: "lastEntry",
      header: t("inactive.columns.lastEntry"),
      cell: (member) => (
        <div>
          <p className="text-sm">
            {member.lastEntryDate ? date(member.lastEntryDate) : t("inactive.neverLogged")}
          </p>
          <p className="text-xs text-muted-foreground">
            {member.lastEntryDate ? "" : `${t("inactive.added", { date: date(member.addedOn) })}, `}
            {t("inactive.monthsAgo", { count: member.months })}
          </p>
        </div>
      ),
    },
    {
      id: "project",
      header: t("inactive.columns.project"),
      cell: (member) => member.lastProjectName ?? "–",
    },
    {
      id: "state",
      header: t("inactive.columns.state"),
      cell: (member) => (
        <div className="grid justify-items-start gap-1">
          <Badge tone="neutral">{t(stateLabels[member.status])}</Badge>
          {member.openSchedule ? (
            <>
              <Badge tone="warning">{t("inactive.openSchedule")}</Badge>
              <p className="text-xs text-muted-foreground">{t("inactive.openScheduleHint")}</p>
            </>
          ) : null}
          {member.openTimesheets > 0 ? (
            <Badge tone="warning">
              {t("inactive.openTimesheets", { count: member.openTimesheets })}
            </Badge>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="grid gap-8">
      {result ? (
        <ResultBanner tone={result.status === "error" ? "error" : "success"}>
          {result.message}
        </ResultBanner>
      ) : null}

      <section className="grid gap-3" aria-labelledby="inactive-waiting">
        <h2 id="inactive-waiting" className="font-ui text-lg font-semibold">
          {t("inactive.waiting")}
        </h2>
        <DataTable
          aria-label={t("inactive.waiting")}
          rows={waiting}
          getRowKey={(member) => member.id}
          displayMode="responsive"
          empty={t("inactive.waitingEmpty")}
          columns={columns}
          rowActionsLabel={t("table.rowActions")}
          rowActions={(member) => (
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                icon={BellOff}
                aria-label={t("inactive.snoozeNamed", { name: member.name })}
                disabled={pendingKey !== null}
                loading={pendingKey === `snooze:${member.id}`}
                onClick={() =>
                  run(`snooze:${member.id}`, () => setInactivitySnoozeAction(member.id, true))
                }
              >
                {t("inactive.snooze")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="soft"
                icon={Archive}
                aria-label={t("inactive.archiveNamed", { name: member.name })}
                disabled={pendingKey !== null || member.openSchedule || member.openTimesheets > 0}
                onClick={() => {
                  setResult(null);
                  setArchiving(member);
                }}
              >
                {t("inactive.archive")}
              </Button>
            </div>
          )}
        />
      </section>

      {snoozed.length > 0 ? (
        <section className="grid gap-3" aria-labelledby="inactive-snoozed">
          <h2 id="inactive-snoozed" className="font-ui text-lg font-semibold">
            {t("inactive.snoozed")}
          </h2>
          <DataTable
            aria-label={t("inactive.snoozed")}
            rows={snoozed}
            getRowKey={(member) => member.id}
            displayMode="responsive"
            columns={[
              ...columns.slice(0, 3),
              {
                id: "snoozedUntil",
                header: t("inactive.columns.snoozedUntil"),
                cell: (member) => (
                  <div>
                    <p className="text-sm">
                      {member.snoozedUntil ? date(member.snoozedUntil) : null}
                    </p>
                    {member.snoozedByName ? (
                      <p className="text-xs text-muted-foreground">
                        {t("inactive.snoozedBy", { name: member.snoozedByName })}
                      </p>
                    ) : null}
                  </div>
                ),
              },
            ]}
            rowActionsLabel={t("table.rowActions")}
            rowActions={(member) => (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                icon={BellRing}
                aria-label={t("inactive.endSnoozeNamed", { name: member.name })}
                disabled={pendingKey !== null}
                loading={pendingKey === `resume:${member.id}`}
                onClick={() =>
                  run(`resume:${member.id}`, () => setInactivitySnoozeAction(member.id, false))
                }
              >
                {t("inactive.endSnooze")}
              </Button>
            )}
          />
        </section>
      ) : null}

      {anonymizable.length > 0 ? (
        <section className="grid gap-3" aria-labelledby="inactive-anonymizable">
          <div className="grid gap-1">
            <h2 id="inactive-anonymizable" className="font-ui text-lg font-semibold">
              {t("inactive.anonymizable")}
            </h2>
            <p className="max-w-prose text-sm text-muted-foreground">
              {t("inactive.anonymizableHint", { years: retentionYears })}
            </p>
          </div>
          <DataTable
            aria-label={t("inactive.anonymizable")}
            rows={anonymizable}
            getRowKey={(member) => member.id}
            displayMode="responsive"
            columns={[
              {
                id: "person",
                header: t("inactive.columns.person"),
                mobileLabel: null,
                cell: (member) => (
                  <div>
                    <p className="font-ui text-sm font-semibold text-foreground">{member.name}</p>
                    <p className="text-xs text-muted-foreground">{member.email}</p>
                  </div>
                ),
              },
              {
                id: "lastRecord",
                header: t("inactive.columns.lastRecord"),
                cell: (member) => (
                  <div>
                    <p className="text-sm">
                      {member.lastRecord ? date(member.lastRecord.date) : t("inactive.noRecord")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {member.lastRecord
                        ? t(recordLabels[member.lastRecord.kind])
                        : t("inactive.archivedOn", { date: date(member.archivedOn) })}
                    </p>
                  </div>
                ),
              },
              {
                id: "retentionEnd",
                header: t("inactive.columns.retentionEnd"),
                cell: (member) => (
                  <div>
                    <p className="text-sm">{date(member.retentionEndsOn)}</p>
                    {member.snoozedUntil ? (
                      <p className="text-xs text-muted-foreground">
                        {t("inactive.snoozedUntil", { date: date(member.snoozedUntil) })}
                        {member.snoozedByName
                          ? ` ${t("inactive.snoozedBy", { name: member.snoozedByName })}`
                          : null}
                      </p>
                    ) : null}
                  </div>
                ),
              },
            ]}
            rowActionsLabel={t("table.rowActions")}
            rowActions={(member) => (
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  icon={member.snoozedUntil ? BellRing : BellOff}
                  aria-label={t(
                    member.snoozedUntil ? "inactive.endSnoozeNamed" : "inactive.snoozeNamed",
                    { name: member.name },
                  )}
                  disabled={pendingKey !== null}
                  loading={pendingKey === `snooze:${member.id}`}
                  onClick={() =>
                    run(`snooze:${member.id}`, () =>
                      setInactivitySnoozeAction(member.id, !member.snoozedUntil),
                    )
                  }
                >
                  {t(member.snoozedUntil ? "inactive.endSnooze" : "inactive.snooze")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="soft"
                  icon={UserX}
                  aria-label={t("inactive.anonymizeNamed", { name: member.name })}
                  disabled={pendingKey !== null}
                  onClick={() => {
                    setResult(null);
                    setAnonymizing(member);
                  }}
                >
                  {t("inactive.anonymize")}
                </Button>
              </div>
            )}
          />
        </section>
      ) : null}

      <ArchiveMemberDialog
        member={archiving}
        isEmployee={archiving?.profile === "EMPLOYEE"}
        pending={archiving !== null && pendingKey === `archive:${archiving.id}`}
        onOpenChange={(open) => {
          if (!open) setArchiving(null);
        }}
        onConfirm={(member) =>
          run(`archive:${member.id}`, () => archiveInactiveMemberAction(member.id))
        }
      />
      {anonymizing ? (
        <AnonymizeMemberDialog
          member={anonymizing}
          pending={pendingKey === `anonymize:${anonymizing.id}`}
          onClose={() => setAnonymizing(null)}
          onConfirm={(acceptUnsent) =>
            run(`anonymize:${anonymizing.id}`, () =>
              anonymizeMemberAction(anonymizing.id, acceptUnsent),
            )
          }
        />
      ) : null}
    </div>
  );
}
