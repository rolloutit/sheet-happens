"use client";

import {
  FilePlus2,
  FileSignature,
  FileText,
  FolderOpen,
  Search,
  TrendingUp,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

import {
  ContractDetailsEditor,
  contractRoute,
  ContractStarter,
  signedCopyHref,
  SignedCopyUpload,
} from "@/app/admin/contracts/ContractLaunchers";
import { payOf, subjectName, type ContractRow } from "@/app/admin/contracts/contract-rows";
import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { focusChromeWithinClassName } from "@/src/components/ui/focusRing";
import { FormSection } from "@/src/components/ui/FormSection";
import { ProjectColorSwatch } from "@/src/components/ui/ProjectColorSwatch";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { SegmentedControl } from "@/src/components/ui/SegmentedControl";
import { DataTable } from "@/src/components/ui/Table";
import { usePayLabel } from "@/src/i18n/pay-label";
import type { ContractKind } from "@/src/lib/contracts";
import { formatDateLabel } from "@/src/lib/formatting";
import type { SelectOption } from "@/src/lib/member-preferences";
import type { ProjectColorToken } from "@/src/lib/project-colors";
import { cn } from "@/src/lib/utils";
import type { ContractSummary } from "@/src/server/contracts";
import { ManageContractsDialog } from "./ManageContractsDialog";
import { PayslipSalariesLauncher } from "./PayslipSalariesLauncher";
import { PayChangeLauncher, type PayChangeTarget } from "./PayChangeLauncher";

type Filter = "all" | "missing" | "unsigned" | "ended";

const STATE_TONES = {
  missing: "warning",
  draft: "neutral",
  unsigned: "info",
  signed: "success",
  unknown: "warning",
  original: "neutral",
} as const;
const isUnsigned = (row: ContractRow) => row.state === "draft" || row.state === "unsigned";

/**
 * Which pay has its signed document, and the way to the ones that do not: the orders of the
 * contractors, or the salaries and contract amendments of the employees.
 */
export function ContractsSection({
  kind,
  rows,
  currencyOptions,
}: {
  kind: ContractKind;
  rows: ContractRow[];
  currencyOptions: readonly SelectOption[];
}) {
  const t = useTranslations("Contracts.list");
  const tManage = useTranslations("Contracts.manage");
  const locale = useLocale();
  const payLabel = usePayLabel();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<{
    key: string;
    as: "create" | "upload" | "manage" | "details";
    /** Only for an upload to a document made here. */
    document?: ContractSummary;
  } | null>(null);
  const [payTarget, setPayTarget] = useState<PayChangeTarget | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const search = query.trim().toLocaleLowerCase(locale);
  const ongoing = rows.filter((row) => !row.ended);
  const visible = rows.filter(
    (row) =>
      (!search || subjectName(row).toLocaleLowerCase(locale).includes(search)) &&
      row.ended === (filter === "ended") &&
      (filter === "missing" ? row.state === "missing" : filter !== "unsigned" || isUnsigned(row)),
  );
  const count = (label: string, value: number) => (value > 0 ? `${label} (${value})` : label);
  // Read from the rows, so a change shows in the open dialog as soon as the page has refreshed.
  const active = rows.find((row) => row.key === open?.key) ?? null;
  const close = () => setOpen(null);

  function primaryAction(row: ContractRow) {
    const nameFor = (action: string) => t("actionFor", { action, subject: subjectName(row) });
    const { document } = row;

    if (row.state === "unknown" || row.state === "original") {
      const label = t(row.state === "unknown" ? "enterSalary" : "changeSalary");
      return (
        <Button
          type="button"
          size="sm"
          variant="soft"
          icon={TrendingUp}
          aria-label={nameFor(label)}
          onClick={() => {
            setMessage(null);
            setPayTarget({ memberId: row.memberId, memberName: row.memberName });
          }}
        >
          {label}
        </Button>
      );
    }

    if (row.state === "missing") {
      return (
        <Button
          type="button"
          size="sm"
          variant="soft"
          icon={FilePlus2}
          aria-label={nameFor(t("create", { kind }))}
          onClick={() => {
            setMessage(null);
            setOpen({ key: row.key, as: "create" });
          }}
        >
          {t("create", { kind })}
        </Button>
      );
    }
    if (row.state === "draft" && document) {
      return (
        <Button asChild size="sm" variant="soft">
          <Link href={contractRoute(document.id)} aria-label={nameFor(t("continue"))}>
            <FileText aria-hidden="true" />
            {t("continue")}
          </Link>
        </Button>
      );
    }
    if (row.state === "unsigned" && document) {
      return (
        <Button
          type="button"
          size="sm"
          variant="soft"
          icon={Upload}
          aria-label={nameFor(t("upload"))}
          onClick={() => {
            setMessage(null);
            setOpen({ key: row.key, as: "upload", document });
          }}
        >
          {t("upload")}
        </Button>
      );
    }
    return document ? (
      <Button asChild size="sm" variant="soft">
        <a href={signedCopyHref(document.id)} aria-label={nameFor(t("openSigned"))}>
          <FileSignature aria-hidden="true" />
          {t("openSigned")}
        </a>
      </Button>
    ) : null;
  }

  return (
    <div>
      <FormSection
        headingLevel={2}
        title={t("title", { kind })}
        description={t("description", { kind })}
      >
        <div className="grid gap-3">
          {message ? (
            <ResultBanner
              tone="success"
              onDismiss={() => setMessage(null)}
              dismissLabel={tManage("close")}
            >
              {message}
            </ResultBanner>
          ) : null}
          {kind === "amendment" ? (
            <PayslipSalariesLauncher
              // Somebody hired again has a salary on record that ended, and is not offered one.
              missing={
                ongoing.filter((row) => row.state === "unknown" && row.salaries.length === 0).length
              }
              onOpen={() => setMessage(null)}
              onSaved={setMessage}
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <label
              className={cn(
                "flex h-10 min-w-[min(16rem,100%)] flex-[1_1_18rem] items-center gap-2 rounded-[var(--radius-md)] border border-border bg-card px-3 shadow-soft",
                focusChromeWithinClassName,
              )}
            >
              <Search className="size-4 text-muted-foreground" aria-hidden="true" />
              <span className="sr-only">{t("search", { kind })}</span>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("search", { kind })}
                className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-subtle-foreground"
              />
            </label>
            <div className="min-w-0 max-w-full overflow-x-auto">
              <SegmentedControl
                label={t("filter")}
                size="sm"
                value={filter}
                onValueChange={(value) => setFilter(value as Filter)}
                className="whitespace-nowrap"
                items={[
                  { value: "all", label: t("filters.all") },
                  {
                    value: "missing",
                    label: count(
                      t("filters.missing"),
                      ongoing.filter((row) => row.state === "missing").length,
                    ),
                  },
                  {
                    value: "unsigned",
                    label: count(t("filters.unsigned"), ongoing.filter(isUnsigned).length),
                  },
                  { value: "ended", label: t("filters.ended") },
                ]}
              />
            </div>
          </div>
          <DataTable
            caption={t("caption", { kind })}
            aria-label={t("caption", { kind })}
            rows={visible}
            getRowKey={(row) => row.key}
            displayMode="responsive"
            density="comfortable"
            empty={rows.length === 0 ? t("empty", { kind }) : t("emptyFiltered")}
            columns={[
              {
                id: "person",
                header: t("columns.person"),
                mobileLabel: t("columns.person"),
                cell: (row) => (
                  <span className="font-ui text-sm font-semibold text-foreground">
                    {row.memberName}
                  </span>
                ),
              },
              ...(kind === "order"
                ? [
                    {
                      id: "project",
                      header: t("columns.project"),
                      mobileLabel: t("columns.project"),
                      cell: (row: ContractRow) => (
                        <div className="grid grid-cols-[auto_1fr] items-baseline gap-2 text-sm text-foreground">
                          <ProjectColorSwatch
                            colorToken={row.projectColorToken as ProjectColorToken}
                            size="sm"
                          />
                          <span>{row.projectName}</span>
                        </div>
                      ),
                    },
                  ]
                : []),
              {
                id: "pay",
                header: t("columns.pay", { kind }),
                mobileLabel: t("columns.pay", { kind }),
                cell: ({ pay, isCurrent }) =>
                  pay ? (
                    <div className="grid justify-items-start gap-1">
                      <span className="font-ui text-sm font-semibold text-foreground">
                        {payLabel(kind, pay)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {t("since", { date: formatDateLabel(pay.effectiveFrom, locale) })}
                      </span>
                      {isCurrent ? null : <Badge tone="info">{t("upcoming")}</Badge>}
                    </div>
                  ) : (
                    <span className="text-sm text-muted-foreground">{t("payUnknown")}</span>
                  ),
              },
              {
                id: "status",
                header: t("columns.status", { kind }),
                mobileLabel: t("columns.status", { kind }),
                cell: (row) => (
                  <div className="grid justify-items-start gap-1">
                    <Badge tone={STATE_TONES[row.state]}>{t(`states.${row.state}`)}</Badge>
                    {row.amountDiffers && row.document ? (
                      <span className="text-xs text-warning">
                        {t("amountDiffers", {
                          kind,
                          pay: payLabel(kind, row.document),
                        })}
                      </span>
                    ) : null}
                    {row.previousDiffers ? (
                      <span className="text-xs text-warning">{t("previousDiffers", { kind })}</span>
                    ) : null}
                    {row.state === "original" ? (
                      <span className="text-xs text-muted-foreground">{t("originalHint")}</span>
                    ) : null}
                  </div>
                ),
              },
            ]}
            rowActions={(row) => (
              <div className="flex flex-wrap justify-end gap-1 lg:flex-nowrap">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  icon={FolderOpen}
                  aria-label={t("actionFor", {
                    action: t("manage"),
                    subject: subjectName(row),
                  })}
                  onClick={() => {
                    setMessage(null);
                    setOpen({ key: row.key, as: "manage" });
                  }}
                >
                  {t("manage")}
                </Button>
                {primaryAction(row)}
              </div>
            )}
          />
        </div>
      </FormSection>

      {active?.pay && open?.as === "create" ? (
        <ContractStarter subject={{ ...active, pay: active.pay }} onClose={close} />
      ) : null}
      {active?.pay && open?.as === "upload" ? (
        <SignedCopyUpload
          subject={{ ...active, pay: open.document ? payOf(open.document) : active.pay }}
          documentId={open.document?.id}
          onClose={close}
          onSaved={setMessage}
        />
      ) : null}
      {active && open?.as === "details" ? (
        <ContractDetailsEditor row={active} onClose={close} onSaved={setMessage} />
      ) : null}
      {active && open?.as === "manage" ? (
        <ManageContractsDialog
          row={active}
          onClose={close}
          onEditDetails={() => setOpen({ key: active.key, as: "details" })}
          onUpload={(document) => setOpen({ key: active.key, as: "upload", document })}
          onAddEarlier={(salaryFrom) => {
            close();
            setPayTarget({ memberId: active.memberId, memberName: active.memberName, salaryFrom });
          }}
          onSalaryRemoved={(removed) => {
            close();
            setMessage(removed);
          }}
        />
      ) : null}
      <PayChangeLauncher
        target={payTarget}
        currencyOptions={currencyOptions}
        onClose={() => setPayTarget(null)}
        onSaved={setMessage}
      />
    </div>
  );
}
