"use client";

import { FilePlus2, FileSignature, FileText, FolderOpen, Search, Upload } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { removeSignedCopyAction } from "@/app/admin/contracts/actions";
import {
  OrderDetailsEditor,
  orderRoute,
  OrderStarter,
  signedCopyHref,
  SignedOrderUpload,
} from "@/app/admin/contracts/OrderLaunchers";
import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import { focusChromeWithinClassName } from "@/src/components/ui/focusRing";
import { FormSection } from "@/src/components/ui/FormSection";
import { ProjectColorSwatch } from "@/src/components/ui/ProjectColorSwatch";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { SegmentedControl } from "@/src/components/ui/SegmentedControl";
import { DataTable } from "@/src/components/ui/Table";
import { formatDateLabel, formatRate } from "@/src/lib/formatting";
import type { ProjectColorToken } from "@/src/lib/project-colors";
import { cn } from "@/src/lib/utils";
import type { OrderDocumentSummary, OrderStatusRow } from "@/src/server/contracts";

type Filter = "all" | "missing" | "unsigned" | "ended";

const STATE_TONES = {
  missing: "warning",
  draft: "neutral",
  unsigned: "info",
  signed: "success",
} as const;
const STATUS_TONES = {
  DRAFT: "neutral",
  DOWNLOADED: "info",
  SIGNED: "success",
  VOID: "neutral",
} as const;

const keyOf = (row: OrderStatusRow) => `${row.assignmentId}:${row.effectiveFrom}`;
const isUnsigned = (row: OrderStatusRow) => row.state === "draft" || row.state === "unsigned";

/** Which contractor pay has its signed order, and the way to the ones that do not. */
export function OrdersSection({ rows }: { rows: OrderStatusRow[] }) {
  const t = useTranslations("Contracts.orders");
  const tManage = useTranslations("Contracts.manage");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<{
    key: string;
    as: "create" | "upload" | "manage" | "details";
    /** Only for an upload to an order made here. */
    document?: OrderDocumentSummary;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const search = query.trim().toLocaleLowerCase(locale);
  const ongoing = rows.filter((row) => !row.ended);
  const visible = rows.filter(
    (row) =>
      (!search ||
        row.memberName.toLocaleLowerCase(locale).includes(search) ||
        row.projectName.toLocaleLowerCase(locale).includes(search)) &&
      row.ended === (filter === "ended") &&
      (filter === "missing" ? row.state === "missing" : filter !== "unsigned" || isUnsigned(row)),
  );
  const count = (label: string, value: number) => (value > 0 ? `${label} (${value})` : label);
  // Read from the rows, so a change shows in the open dialog as soon as the page has refreshed.
  const active = rows.find((row) => keyOf(row) === open?.key) ?? null;
  const close = () => setOpen(null);

  function primaryAction(row: OrderStatusRow) {
    const nameFor = (action: string) =>
      t("actionFor", { action, name: row.memberName, project: row.projectName });
    const { document } = row;

    if (row.state === "missing") {
      return (
        <Button
          type="button"
          size="sm"
          variant="soft"
          icon={FilePlus2}
          aria-label={nameFor(t("create"))}
          onClick={() => {
            setMessage(null);
            setOpen({ key: keyOf(row), as: "create" });
          }}
        >
          {t("create")}
        </Button>
      );
    }
    if (row.state === "draft" && document) {
      return (
        <Button asChild size="sm" variant="soft">
          <Link href={orderRoute(document.id)} aria-label={nameFor(t("continue"))}>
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
            setOpen({ key: keyOf(row), as: "upload", document });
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
    <div id="orders" className="scroll-mt-24">
      <FormSection title={t("title")} description={t("description")}>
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
          <div className="flex flex-wrap items-center gap-3">
            <label
              className={cn(
                "flex h-10 min-w-[min(16rem,100%)] flex-[1_1_18rem] items-center gap-2 rounded-[var(--radius-md)] border border-border bg-card px-3 shadow-soft",
                focusChromeWithinClassName,
              )}
            >
              <Search className="size-4 text-muted-foreground" aria-hidden="true" />
              <span className="sr-only">{t("search")}</span>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("search")}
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
            caption={t("caption")}
            aria-label={t("caption")}
            rows={visible}
            getRowKey={keyOf}
            displayMode="responsive"
            density="comfortable"
            empty={rows.length === 0 ? t("empty") : t("emptyFiltered")}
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
              {
                id: "project",
                header: t("columns.project"),
                mobileLabel: t("columns.project"),
                cell: (row) => (
                  <div className="grid grid-cols-[auto_1fr] items-baseline gap-2 text-sm text-foreground">
                    <ProjectColorSwatch
                      colorToken={row.projectColorToken as ProjectColorToken}
                      size="sm"
                    />
                    <span>{row.projectName}</span>
                  </div>
                ),
              },
              {
                id: "pay",
                header: t("columns.pay"),
                mobileLabel: t("columns.pay"),
                cell: (row) => (
                  <div className="grid justify-items-start gap-1">
                    <span className="font-ui text-sm font-semibold text-foreground">
                      {formatRate(row.hourlyRate, row.currencyCode, locale)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t("since", { date: formatDateLabel(row.effectiveFrom, locale) })}
                    </span>
                    {row.isCurrent ? null : <Badge tone="info">{t("upcoming")}</Badge>}
                  </div>
                ),
              },
              {
                id: "status",
                header: t("columns.status"),
                mobileLabel: t("columns.status"),
                cell: (row) => (
                  <div className="grid justify-items-start gap-1">
                    <Badge tone={STATE_TONES[row.state]}>{t(`states.${row.state}`)}</Badge>
                    {row.amountDiffers && row.document ? (
                      <span className="text-xs text-warning">
                        {t("amountDiffers", {
                          rate: formatRate(
                            row.document.hourlyRate,
                            row.document.currencyCode,
                            locale,
                          ),
                        })}
                      </span>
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
                    name: row.memberName,
                    project: row.projectName,
                  })}
                  onClick={() => {
                    setMessage(null);
                    setOpen({ key: keyOf(row), as: "manage" });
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

      {active && open?.as === "create" ? <OrderStarter subject={active} onClose={close} /> : null}
      {active && open?.as === "upload" ? (
        <SignedOrderUpload
          // The order's own amount and day: it can be about an earlier pay than the row.
          subject={{ ...active, ...open.document }}
          documentId={open.document?.id}
          onClose={close}
          onSaved={setMessage}
        />
      ) : null}
      {active && open?.as === "details" ? (
        <OrderDetailsEditor subject={active} onClose={close} onSaved={setMessage} />
      ) : null}
      {active && open?.as === "manage" ? (
        <ManageOrdersDialog
          row={active}
          onClose={close}
          onEditDetails={() => setOpen({ key: keyOf(active), as: "details" })}
          onUpload={(document) => setOpen({ key: keyOf(active), as: "upload", document })}
        />
      ) : null}
    </div>
  );
}

function ManageOrdersDialog({
  row,
  onClose,
  onEditDetails,
  onUpload,
}: {
  row: OrderStatusRow;
  onClose: () => void;
  onEditDetails: () => void;
  /** Without a document: for an order made elsewhere. */
  onUpload: (document?: OrderDocumentSummary) => void;
}) {
  const t = useTranslations("Contracts.manage");
  const locale = useLocale();
  const router = useRouter();
  const [removing, setRemoving] = useState<OrderDocumentSummary | null>(null);
  const [result, setResult] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const describe = (document: OrderDocumentSummary) =>
    t("item", {
      rate: formatRate(document.hourlyRate, document.currencyCode, locale),
      date: formatDateLabel(document.effectiveFrom, locale),
    });

  function remove(document: OrderDocumentSummary) {
    startTransition(async () => {
      const removed = await removeSignedCopyAction(document.id);
      setRemoving(null);
      setResult({
        tone: removed.status,
        text: removed.message ?? "",
      });
      if (removed.status === "success") router.refresh();
    });
  }

  return (
    <Dialog
      open
      // Stays while the removal is on its way, but not while the page behind it refreshes after it.
      onOpenChange={(open) => (open || (pending && removing) ? undefined : onClose())}
    >
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>
            {removing
              ? t("removeTitle")
              : t("title", { name: row.memberName, project: row.projectName })}
          </DialogTitle>
          <DialogDescription>
            {removing ? `${describe(removing)}. ${t("removeBody")}` : t("description")}
          </DialogDescription>
        </DialogHeader>
        {removing ? (
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => setRemoving(null)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={pending}
              onClick={() => remove(removing)}
            >
              {t("removeConfirm")}
            </Button>
          </DialogFooter>
        ) : (
          <>
            {result ? <ResultBanner tone={result.tone}>{result.text}</ResultBanner> : null}
            {row.history.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("empty")}</p>
            ) : (
              <ul className="divide-y divide-border">
                {row.history.map((document) => {
                  const nameFor = (action: string) =>
                    `${action}: ${describe(document)}, ${t("version", { version: document.version })}`;
                  return (
                    <li
                      key={document.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <div className="grid justify-items-start gap-1 text-sm">
                        <span className="font-ui font-semibold text-foreground">
                          {describe(document)}
                        </span>
                        <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
                          {t("version", { version: document.version })}
                          <Badge tone={STATUS_TONES[document.status]}>
                            {t(`statuses.${document.status}`)}
                          </Badge>
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {document.hasText ? (
                          <Button asChild size="sm" variant="ghost">
                            <Link href={orderRoute(document.id)} aria-label={nameFor(t("open"))}>
                              {t("open")}
                            </Link>
                          </Button>
                        ) : null}
                        {document.status === "DOWNLOADED" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={nameFor(t("uploadSigned"))}
                            onClick={() => onUpload(document)}
                          >
                            {t("uploadSigned")}
                          </Button>
                        ) : null}
                        {document.hasSignedFile ? (
                          <>
                            <Button asChild size="sm" variant="ghost">
                              <a
                                href={signedCopyHref(document.id)}
                                aria-label={nameFor(t("openSigned"))}
                              >
                                {t("openSigned")}
                              </a>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={nameFor(t("removeSigned"))}
                              onClick={() => {
                                setResult(null);
                                setRemoving(document);
                              }}
                            >
                              {t("removeSigned")}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <DialogFooter>
              {row.ended ? null : (
                <Button type="button" variant="ghost" onClick={onEditDetails}>
                  {t("editDetails")}
                </Button>
              )}
              {row.ended || row.state === "signed" ? null : (
                <Button type="button" variant="soft" onClick={() => onUpload()}>
                  {t("uploadOther")}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
