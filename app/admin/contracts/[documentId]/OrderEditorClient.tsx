"use client";

import type { Route } from "next";
import { Download, FileSignature } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { ContractSheet } from "@/src/components/sheet/ContractSheet";
import { OrderDetailsDialog } from "@/src/components/sheet/OrderDetailsDialog";
import { Button } from "@/src/components/ui/Button";
import { DatePicker } from "@/src/components/ui/DatePicker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import { Field } from "@/src/components/ui/Field";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { SegmentedControl } from "@/src/components/ui/SegmentedControl";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import {
  CONTRACT_LANGUAGES,
  fillGaps,
  listGaps,
  type ContractContent,
  type ContractLanguage,
  type OrderFieldKey,
} from "@/src/lib/contracts";
import type { OrderForEditing } from "@/src/server/contracts";
import {
  createNextVersionAction,
  finishOrderAction,
  getOrderAction,
  keepProjectTermsAction,
  saveOrderDetailsAction,
  withdrawOrderAction,
} from "../actions";
import { orderRoute, signedCopyHref } from "../OrderLaunchers";
import { useOrderDraft } from "./use-order-draft";

const FORMATS = ["docx", "pdf"] as const;
const RATES_ROUTE = "/admin/rates#orders" as Route;
const other = (language: ContractLanguage): ContractLanguage => (language === "hu" ? "en" : "hu");

type Notice = { tone: "success" | "error"; text: string };

export function OrderEditorClient({ initialOrder }: { initialOrder: OrderForEditing }) {
  const t = useTranslations("Contracts");
  const locale = useLocale();
  const router = useRouter();
  const pickerLabels = usePickerLabels();
  const [order, setOrder] = useState(initialOrder);
  const { draft, save, change, flush, reset, stop, getRevision } = useOrderDraft(initialOrder);
  const [language, setLanguage] = useState<ContractLanguage>(
    order.form.details["contractor.preferredLanguage"] === "en" ? "en" : "hu",
  );
  const [details, setDetails] = useState<{ focus?: OrderFieldKey } | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [asking, setAsking] = useState<"finish" | "withdraw" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, startTransition] = useTransition();

  const isDraft = order.status === "DRAFT";
  const isFinished = order.status === "DOWNLOADED" || order.status === "SIGNED";
  const gaps = [...new Set(CONTRACT_LANGUAGES.flatMap((each) => listGaps(draft.content[each])))];
  const fail = (text: string) => setNotice({ tone: "error", text });

  function edit(content: ContractContent) {
    change({
      content: { ...draft.content, [language]: content },
      // Working on the flagged text is the checking itself; anything else leaves the other behind.
      checkLanguage: draft.checkLanguage === language ? language : other(language),
    });
  }

  /** Puts the server's copy on the screen, with the details given since in its gaps. */
  async function load() {
    const loaded = await getOrderAction(order.id);
    if (loaded.status === "error") {
      fail(loaded.message);
      return;
    }
    setOrder(loaded.data);
    reset(loaded.data);
    // Finished or withdrawn by somebody else: the page around the text is another one, too.
    if (loaded.data.status !== order.status) router.refresh();
  }

  /** The same for a text that cannot be saved now: it stays, and only its gaps are filled. */
  async function fillGapsHere() {
    const loaded = await getOrderAction(order.id);
    if (loaded.status === "error") {
      fail(loaded.message);
      return;
    }
    const { form } = loaded.data;
    setOrder((current) => ({ ...current, form }));
    change({
      content: {
        hu: fillGaps(draft.content.hu, form.details, "hu"),
        en: fillGaps(draft.content.en, form.details, "en"),
      },
    });
  }

  function saveDetails(fields: Partial<Record<OrderFieldKey, string>>) {
    setDetailsError(null);
    startTransition(async () => {
      // Before the text: what was typed into the form must not be lost when the draft cannot be saved.
      const saved = await saveOrderDetailsAction(order.assignmentId, fields);
      if (saved.status === "error") {
        setDetailsError(saved.message);
        return;
      }
      if (await flush()) await load();
      else await fillGapsHere();
      setDetails(null);
    });
  }

  function finish() {
    startTransition(async () => {
      if (!(await flush())) {
        setAsking(null);
        return;
      }
      const finished = await finishOrderAction(order.id, getRevision());
      setAsking(null);
      if (finished.status === "error") fail(finished.message);
      else router.refresh();
    });
  }

  function withdraw() {
    startTransition(async () => {
      const withdrawn = await withdrawOrderAction(order.id);
      setAsking(null);
      if (withdrawn.status === "error") {
        fail(withdrawn.message);
        return;
      }
      stop();
      if (withdrawn.data.removed) router.push(RATES_ROUTE);
      else router.refresh();
    });
  }

  function createNext() {
    startTransition(async () => {
      const next = await createNextVersionAction(order.id);
      if (next.status === "error") fail(next.message);
      else router.push(orderRoute(next.data.id));
    });
  }

  function keepTerms() {
    startTransition(async () => {
      if (!(await flush())) return;
      const kept = await keepProjectTermsAction(order.id);
      setNotice({ tone: kept.status, text: kept.message ?? "" });
    });
  }

  return (
    <div className="grid gap-4">
      <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
        {t(isDraft ? "editor.intro" : isFinished ? "editor.introFinished" : "editor.introVoid")}
      </p>

      {notice ? (
        <ResultBanner
          tone={notice.tone}
          onDismiss={() => setNotice(null)}
          dismissLabel={t("editor.close")}
        >
          {notice.text}
        </ResultBanner>
      ) : null}
      {order.stale ? <ResultBanner tone="warning">{t("editor.stale")}</ResultBanner> : null}
      {isDraft && gaps.length > 0 ? (
        <ResultBanner tone="warning">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {t("editor.gapsLeft", { count: gaps.length })}
            <Button type="button" variant="link" onClick={() => setDetails({ focus: gaps[0] })}>
              {t("editor.fillGaps")}
            </Button>
          </span>
        </ResultBanner>
      ) : null}
      {isDraft && draft.checkLanguage ? (
        <ResultBanner tone="info">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {t(`editor.check.${draft.checkLanguage}`)}
            <Button type="button" variant="link" onClick={() => change({ checkLanguage: null })}>
              {t("editor.checked")}
            </Button>
          </span>
        </ResultBanner>
      ) : null}

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <SegmentedControl
            label={t("editor.languages")}
            value={language}
            onValueChange={(value) => setLanguage(value as ContractLanguage)}
            items={CONTRACT_LANGUAGES.map((each) => ({ value: each, label: t(`editor.${each}`) }))}
          />
          {isDraft ? (
            <Field label={t("editor.issuedOn")} className="w-48">
              {({ id }) => (
                <DatePicker
                  id={id}
                  label={t("editor.issuedOn")}
                  locale={locale}
                  value={draft.issuedOn}
                  clearable={false}
                  labels={pickerLabels.date}
                  onValueChange={(issuedOn) => (issuedOn ? change({ issuedOn }) : undefined)}
                />
              )}
            </Field>
          ) : null}
        </div>
        {isDraft ? (
          <div role="status" className="text-sm text-muted-foreground">
            {save.status === "failed" || save.status === "conflict" ? (
              <span className="flex flex-wrap items-center gap-x-3 text-destructive-bright">
                {save.message ?? t("editor.saveFailed")}
                <Button
                  type="button"
                  variant="link"
                  onClick={() =>
                    save.status === "conflict" ? startTransition(load) : void flush()
                  }
                >
                  {t(save.status === "conflict" ? "editor.reload" : "editor.retry")}
                </Button>
              </span>
            ) : (
              t(`editor.${save.status}`)
            )}
          </div>
        ) : null}
      </div>

      {isFinished ? (
        <section
          aria-label={t("editor.downloads")}
          className="flex flex-wrap gap-2 rounded-[var(--radius-lg)] border border-border bg-card p-4"
        >
          {CONTRACT_LANGUAGES.flatMap((each) =>
            FORMATS.map((format) => (
              <Button key={`${each}-${format}`} asChild variant="soft">
                <a
                  href={`/admin/contracts/${order.id}/file?lang=${each}&format=${format}`}
                  download
                >
                  <Download aria-hidden="true" />
                  {t(`editor.download.${each}.${format}`)}
                </a>
              </Button>
            )),
          )}
          {order.status === "SIGNED" ? (
            <Button asChild variant="soft">
              <a href={signedCopyHref(order.id)}>
                <FileSignature aria-hidden="true" />
                {t("editor.openSigned")}
              </a>
            </Button>
          ) : null}
        </section>
      ) : null}

      <ContractSheet
        // Each language is a text of its own, so the caret and the undo steps do not carry over.
        key={language}
        content={draft.content[language]}
        values={{ ...order.values, issuedOn: draft.issuedOn }}
        language={language}
        readOnly={!isDraft}
        onChange={edit}
        onGapClick={isDraft ? (focus) => setDetails({ focus }) : undefined}
      />

      <div className="flex flex-wrap items-center justify-end gap-2">
        {isDraft || order.status === "DOWNLOADED" ? (
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => setAsking("withdraw")}
          >
            {t(isDraft ? "editor.withdrawDraft" : "editor.withdrawFinished")}
          </Button>
        ) : null}
        {isDraft ? (
          <>
            <Button
              type="button"
              variant="soft"
              disabled={pending}
              title={t("editor.keepTermsHint")}
              onClick={keepTerms}
            >
              {t("editor.keepTerms")}
            </Button>
            <Button
              type="button"
              disabled={pending || gaps.length > 0 || order.stale}
              onClick={() => setAsking("finish")}
            >
              {t("editor.finish")}
            </Button>
          </>
        ) : isFinished ? (
          <Button type="button" variant="soft" loading={pending} onClick={createNext}>
            {t("editor.newVersion")}
          </Button>
        ) : null}
      </div>

      {details ? (
        <OrderDetailsDialog
          open
          mode="missing"
          memberName={order.memberName}
          projectName={order.projectName}
          state={{ status: "ready", form: order.form }}
          focusField={details.focus}
          pending={pending}
          error={detailsError}
          onOpenChange={(open) => {
            if (!open) setDetails(null);
          }}
          onSubmit={saveDetails}
        />
      ) : null}
      <ConfirmDialog
        open={asking !== null}
        title={t(
          asking === "finish"
            ? "editor.finishTitle"
            : isDraft
              ? "editor.withdrawDraftTitle"
              : "editor.withdrawFinishedTitle",
        )}
        body={t(
          asking === "finish"
            ? "editor.finishBody"
            : isDraft
              ? "editor.withdrawDraftBody"
              : "editor.withdrawFinishedBody",
        )}
        confirm={t(
          asking === "finish"
            ? "editor.finishConfirm"
            : isDraft
              ? "editor.withdrawDraft"
              : "editor.withdrawFinished",
        )}
        danger={asking !== "finish"}
        pending={pending}
        onCancel={() => setAsking(null)}
        onConfirm={asking === "finish" ? finish : withdraw}
      />
    </div>
  );
}

function ConfirmDialog({
  open,
  title,
  body,
  confirm,
  danger,
  pending,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body: string;
  confirm: string;
  danger: boolean;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useTranslations("Contracts.editor");

  return (
    <Dialog open={open} onOpenChange={(next) => (next || pending ? undefined : onCancel())}>
      <DialogContent closeLabel={t("close")}>
        <DialogHeader className="pr-8">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            variant={danger ? "danger" : "primary"}
            loading={pending}
            onClick={onConfirm}
          >
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
