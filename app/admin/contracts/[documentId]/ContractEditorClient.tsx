"use client";

import { Download, FileSignature } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { ContractSheet } from "@/src/components/sheet/ContractSheet";
import { ContractDetailsDialog } from "@/src/components/sheet/ContractDetailsDialog";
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
  fillGaps,
  isTerminationKind,
  listGaps,
  type ContractContent,
  type ContractFieldKey,
  type ContractLanguage,
} from "@/src/lib/contracts";
import type { ContractDetailsInput, ContractForEditing } from "@/src/server/contracts";
import {
  createNextVersionAction,
  finishContractAction,
  getContractAction,
  keepProjectTermsAction,
  saveContractDetailsAction,
  withdrawContractAction,
} from "../actions";
import { contractRoute, signedCopyHref } from "../ContractLaunchers";
import { listRoute, subjectName } from "../contract-rows";
import { useContractDraft } from "./use-contract-draft";

const FORMATS = ["docx", "pdf"] as const;
const other = (language: ContractLanguage): ContractLanguage => (language === "hu" ? "en" : "hu");

type Notice = { tone: "success" | "error"; text: string };

export function ContractEditorClient({ initialContract }: { initialContract: ContractForEditing }) {
  const t = useTranslations("Contracts");
  const locale = useLocale();
  const router = useRouter();
  const pickerLabels = usePickerLabels();
  const [contract, setContract] = useState(initialContract);
  const { kind, languages } = contract;
  const translated = languages.length > 1;
  // Its dates belong together, so they are changed in its form and not one by one.
  const termination = isTerminationKind(kind) ? kind : undefined;
  const { draft, save, change, flush, reset, stop, getRevision } =
    useContractDraft(initialContract);
  const [language, setLanguage] = useState<ContractLanguage>(
    translated && contract.form.details["contractor.preferredLanguage"] === "en" ? "en" : "hu",
  );
  const [details, setDetails] = useState<{ focus?: ContractFieldKey } | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [asking, setAsking] = useState<"finish" | "withdraw" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, startTransition] = useTransition();

  const isDraft = contract.status === "DRAFT";
  const isFinished = contract.status === "DOWNLOADED" || contract.status === "SIGNED";
  const text = draft.content[language];
  const texts = languages.flatMap((each) => draft.content[each] ?? []);
  const gaps = [...new Set(texts.flatMap(listGaps))];
  const fail = (text: string) => setNotice({ tone: "error", text });

  function edit(content: ContractContent) {
    change({
      content: { ...draft.content, [language]: content },
      // Working on the flagged text is the checking itself; anything else leaves the other behind.
      checkLanguage:
        !translated || draft.checkLanguage === language ? draft.checkLanguage : other(language),
    });
  }

  /** Puts the server's copy on the screen, with the details given since in its gaps. */
  async function load() {
    const loaded = await getContractAction(contract.id);
    if (loaded.status === "error") {
      fail(loaded.message);
      return;
    }
    setContract(loaded.data);
    reset(loaded.data);
    // Finished or withdrawn by somebody else: the page around the text is another one, too.
    if (loaded.data.status !== contract.status) router.refresh();
  }

  /** The same for a text that cannot be saved now: it stays, and only its gaps are filled. */
  async function fillGapsHere() {
    const loaded = await getContractAction(contract.id);
    if (loaded.status === "error") {
      fail(loaded.message);
      return;
    }
    const { form } = loaded.data;
    setContract((current) => ({ ...current, form }));
    change({
      content: Object.fromEntries(
        languages.flatMap((each) => {
          const content = draft.content[each];
          return content ? [[each, fillGaps(content, form.details, each)]] : [];
        }),
      ),
    });
  }

  function saveDetails(fields: ContractDetailsInput) {
    setDetailsError(null);
    startTransition(async () => {
      // Before the text: what was typed into the form must not be lost when the draft cannot be saved.
      const saved = await saveContractDetailsAction(
        { memberId: contract.memberId, assignmentId: contract.assignmentId, termination },
        fields,
      );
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
      const finished = await finishContractAction(contract.id, getRevision());
      setAsking(null);
      if (finished.status === "error") fail(finished.message);
      else router.refresh();
    });
  }

  function withdraw() {
    startTransition(async () => {
      const withdrawn = await withdrawContractAction(contract.id);
      setAsking(null);
      if (withdrawn.status === "error") {
        fail(withdrawn.message);
        return;
      }
      stop();
      if (withdrawn.data.removed) router.push(listRoute(contract));
      else router.refresh();
    });
  }

  /** Stored first: the form has to know the latest revision to write the text again. */
  function reopenForm() {
    startTransition(async () => {
      if (await flush()) router.push(listRoute(contract));
    });
  }

  function createNext() {
    startTransition(async () => {
      const next = await createNextVersionAction(contract.id);
      if (next.status === "error") fail(next.message);
      else router.push(contractRoute(next.data.id));
    });
  }

  function keepTerms() {
    startTransition(async () => {
      if (!(await flush())) return;
      const kept = await keepProjectTermsAction(contract.id);
      setNotice({ tone: kept.status, text: kept.message ?? "" });
    });
  }

  return (
    <div className="grid gap-4">
      <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
        {t(isDraft ? "editor.intro" : isFinished ? "editor.introFinished" : "editor.introVoid", {
          kind,
        })}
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
      {contract.stale ? (
        <ResultBanner tone="warning">{t("editor.stale", { kind })}</ResultBanner>
      ) : null}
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
          {translated ? (
            <SegmentedControl
              label={t("editor.languages")}
              value={language}
              onValueChange={(value) => setLanguage(value as ContractLanguage)}
              items={languages.map((each) => ({ value: each, label: t(`editor.${each}`) }))}
            />
          ) : null}
          {isDraft && termination ? (
            <Button type="button" variant="soft" disabled={pending} onClick={reopenForm}>
              {t("editor.reopenForm")}
            </Button>
          ) : isDraft ? (
            <Field label={t("editor.issuedOn", { kind })} className="w-48">
              {({ id }) => (
                <DatePicker
                  id={id}
                  label={t("editor.issuedOn", { kind })}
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
          {languages.flatMap((each) =>
            FORMATS.map((format) => (
              <Button key={`${each}-${format}`} asChild variant="soft">
                <a
                  href={`/admin/contracts/${contract.id}/file?lang=${each}&format=${format}`}
                  download
                >
                  <Download aria-hidden="true" />
                  {t(`editor.download.${translated ? each : "only"}.${format}`)}
                </a>
              </Button>
            )),
          )}
          {contract.status === "SIGNED" ? (
            <Button asChild variant="soft">
              <a href={signedCopyHref(contract.id)}>
                <FileSignature aria-hidden="true" />
                {t("editor.openSigned")}
              </a>
            </Button>
          ) : null}
        </section>
      ) : null}

      {text ? (
        <ContractSheet
          // Each language is a text of its own, so the caret and the undo steps do not carry over.
          key={language}
          kind={kind}
          content={text}
          values={{ ...contract.values, issuedOn: draft.issuedOn }}
          language={language}
          readOnly={!isDraft}
          onChange={edit}
          onGapClick={isDraft ? (focus) => setDetails({ focus }) : undefined}
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {isDraft || contract.status === "DOWNLOADED" ? (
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
            {kind === "order" ? (
              <Button
                type="button"
                variant="soft"
                disabled={pending}
                title={t("editor.keepTermsHint")}
                onClick={keepTerms}
              >
                {t("editor.keepTerms")}
              </Button>
            ) : null}
            <Button
              type="button"
              disabled={pending || gaps.length > 0 || contract.stale}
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
        <ContractDetailsDialog
          open
          mode="missing"
          kind={kind}
          subject={subjectName(contract)}
          state={{ status: "ready", form: contract.form }}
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
          { kind },
        )}
        body={t(
          asking === "finish"
            ? "editor.finishBody"
            : isDraft
              ? "editor.withdrawDraftBody"
              : "editor.withdrawFinishedBody",
          { kind },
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
