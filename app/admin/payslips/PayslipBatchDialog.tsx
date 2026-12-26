"use client";

import { CircleCheck, CircleX, FileCheck, RotateCcw } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { usePayslipReconcileText } from "@/app/admin/leave/use-payslip-reconcile-text";
import { PayslipBatchReviewList } from "@/src/components/sheet/PayslipBatchReview";
import { Button } from "@/src/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import { Dropzone } from "@/src/components/ui/Dropzone";
import { formatMonthLabel } from "@/src/lib/formatting";
import {
  PAYSLIP_BATCH_MAX_BYTES,
  payslipBatchRows,
  toPayslipBatchDecisions,
  viewPayslipBatchRows,
  type PayslipBatchReview,
  type PayslipBatchRow,
} from "@/src/lib/payslip-batch";
import type { PayslipBatchResult } from "@/src/server/payslips";
import type { PayslipBatchPagesState } from "./action-state";
import {
  importPayslipBatchAction,
  readPayslipBatchPagesAction,
  reviewPayslipBatchAction,
} from "./actions";

type Step =
  | { name: "file" }
  | { name: "review"; file: File; review: PayslipBatchReview; rows: PayslipBatchRow[] }
  | { name: "results"; file: File; results: PayslipBatchResult[] };

/** The accountant's PDF of everybody's payslips: sorted here, checked by an admin, then uploaded. */
export function PayslipBatchDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("Payslips");
  const router = useRouter();
  const [step, setStep] = useState<Step>({ name: "file" });
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const previewRef = useRef<HTMLDivElement>(null);

  function readFile(file: File) {
    setError(null);
    if (file.size > PAYSLIP_BATCH_MAX_BYTES) {
      setError(t("errors.fileTooLarge"));
      return;
    }
    startTransition(async () => {
      const result = await call(() => reviewPayslipBatchAction(toFormData(file)), t);
      if (result.status === "error") {
        setError(result.message);
        return;
      }
      const rows = payslipBatchRows(result.review);
      const views = viewPayslipBatchRows(rows, result.review.uploaded);
      setStep({ name: "review", file, review: result.review, rows });
      // The first page that needs a look, or the first one.
      setOpenIndex(
        Math.max(
          0,
          views.findIndex((view) => view.status !== "matched"),
        ),
      );
    });
  }

  function finish(file: File, review: PayslipBatchReview, rows: PayslipBatchRow[]) {
    setError(null);
    const decisions = toPayslipBatchDecisions(rows, viewPayslipBatchRows(rows, review.uploaded));
    startTransition(async () => {
      const formData = toFormData(file, { decisions });
      const result = await call(() => importPayslipBatchAction(formData), t);
      if (result.status === "error") {
        setError(result.message);
        return;
      }
      setStep({ name: "results", file, results: result.results });
      router.refresh();
    });
  }

  function showPages(index: number) {
    setOpenIndex(index);
    // Below the list on a narrow screen; beside it, where this moves nothing, on a wide one.
    previewRef.current?.scrollIntoView({ block: "nearest" });
  }

  const views = step.name === "review" ? viewPayslipBatchRows(step.rows, step.review.uploaded) : [];
  const selected =
    step.name === "review" ? views.filter((_, index) => step.rows[index]!.selected) : [];
  const incomplete = selected.filter((view) => !view.ready).length;
  const openRow = step.name === "review" && openIndex !== null ? step.rows[openIndex] : undefined;
  const failed =
    step.name === "results" ? step.results.filter(({ status }) => status === "failed").length : 0;

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent
        className={
          step.name === "review"
            ? "max-h-[calc(100dvh-2rem)] max-w-6xl grid-rows-[auto_minmax(0,1fr)_auto]"
            : "max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto"
        }
        closeLabel={t("actions.close")}
        // A stray click must not throw away what was checked so far.
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{t("batch.title")}</DialogTitle>
          <DialogDescription>
            {step.name === "results"
              ? t("batch.results.summary", { done: step.results.length - failed, failed })
              : t(`batch.description.${step.name}`)}
          </DialogDescription>
        </DialogHeader>

        {step.name === "file" ? (
          <Dropzone
            label={isPending ? t("batch.reading") : t("batch.dropzone")}
            description={t("batch.dropzoneDescription")}
            accept="application/pdf,.pdf"
            disabled={isPending}
            error={error ?? undefined}
            aria-busy={isPending}
            onFilesSelected={([file]) => file && readFile(file)}
            onFilesRejected={() => setError(t("errors.pdfRequired"))}
          />
        ) : null}

        {step.name === "review" ? (
          <>
            <div className="grid min-h-0 grid-cols-1 gap-4 overflow-y-auto lg:grid-cols-2 lg:overflow-hidden">
              <PayslipBatchReviewList
                className="lg:min-h-0 lg:overflow-y-auto lg:pr-2"
                review={step.review}
                rows={step.rows}
                openIndex={openIndex}
                disabled={isPending}
                onOpen={showPages}
                onRowChange={(index, row) =>
                  setStep({ ...step, rows: step.rows.map((old, at) => (at === index ? row : old)) })
                }
              />
              <div ref={previewRef} className="grid min-h-[60dvh] lg:min-h-0">
                {openRow ? (
                  <PagesPreview
                    key={openRow.item.pages.join("-")}
                    file={step.file}
                    pages={openRow.item.pages}
                    name={openRow.item.printedName ?? t("batch.unnamed")}
                  />
                ) : null}
              </div>
            </div>
            <div className="grid gap-3">
              {error ? (
                <p role="alert" className="text-sm font-medium text-destructive">
                  {error}
                </p>
              ) : null}
              {incomplete > 0 ? (
                <p role="status" className="text-sm text-warning">
                  {t("batch.incomplete", { count: incomplete })}
                </p>
              ) : null}
              <DialogFooter>
                <Button type="button" variant="ghost" disabled={isPending} onClick={onClose}>
                  {t("actions.cancel")}
                </Button>
                <Button
                  type="button"
                  icon={FileCheck}
                  loading={isPending}
                  disabled={selected.length === 0 || incomplete > 0}
                  onClick={() => finish(step.file, step.review, step.rows)}
                >
                  {t("batch.finish", { count: selected.length })}
                </Button>
              </DialogFooter>
            </div>
          </>
        ) : null}

        {step.name === "results" ? (
          <>
            <ResultList results={step.results} />
            {error ? (
              <p role="alert" className="text-sm font-medium text-destructive">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              {failed > 0 ? (
                <Button
                  type="button"
                  variant="soft"
                  icon={RotateCcw}
                  loading={isPending}
                  onClick={() => readFile(step.file)}
                >
                  {t("batch.results.again")}
                </Button>
              ) : null}
              <Button type="button" disabled={isPending} onClick={onClose}>
                {t("batch.results.done")}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function PagesPreview({ file, pages, name }: { file: File; pages: number[]; name: string }) {
  const t = useTranslations("Payslips");
  const [state, setState] = useState<PayslipBatchPagesState | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  // The parent gives every row a preview of its own, so the first props are the only ones.
  const request = useRef({ file, pages, t });

  useEffect(() => {
    let current = true;
    let objectUrl: string | null = null;
    const { file, pages, t } = request.current;
    void call(() => readPayslipBatchPagesAction(toFormData(file, { pages })), t).then((result) => {
      if (!current) return;
      setState(result);
      if (result.status === "success") {
        objectUrl = URL.createObjectURL(
          new Blob([new Uint8Array(result.pdf)], { type: "application/pdf" }),
        );
        setUrl(objectUrl);
      }
    });
    return () => {
      current = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, []);

  return (
    <div className="grid rounded-[var(--radius-md)] bg-secondary/60 p-2">
      {url ? (
        <iframe
          src={`${url}#toolbar=0&navpanes=0&view=FitH`}
          title={t("viewer.title", { filename: name })}
          className="h-full w-full rounded-[var(--radius-sm)] bg-white"
        />
      ) : (
        <p role="status" className="place-self-center p-6 text-sm text-muted-foreground">
          {state?.status === "error" ? state.message : t("batch.loadingPages")}
        </p>
      )}
    </div>
  );
}

function ResultList({ results }: { results: PayslipBatchResult[] }) {
  const t = useTranslations("Payslips.batch");
  const locale = useLocale();
  const { describe } = usePayslipReconcileText();

  return (
    <ul aria-label={t("results.listLabel")} className="grid gap-2">
      {results.map((result) => {
        const isFailed = result.status === "failed";
        const Icon = isFailed ? CircleX : CircleCheck;
        return (
          <li
            key={result.pages.join("-")}
            className="flex items-start gap-3 rounded-[var(--radius-md)] border border-border bg-card p-3"
          >
            <Icon
              className={
                isFailed
                  ? "size-5 shrink-0 text-destructive-bright"
                  : "size-5 shrink-0 text-success"
              }
              aria-hidden="true"
            />
            <div className="min-w-0 text-sm">
              <p className="font-semibold text-foreground">
                {result.name ?? t("unnamed")} · {formatMonthLabel(`${result.month}-01`, locale)}
              </p>
              <p className="text-foreground">
                {isFailed ? t(`results.failures.${result.reason}`) : t(`results.${result.status}`)}
              </p>
              {isFailed ? null : (
                <p className="text-muted-foreground">
                  {t("results.leave", { text: describe(result.leaveReconciliation).text })}
                </p>
              )}
              {!isFailed && result.invitation ? (
                <p
                  className={
                    result.invitation === "sent" ? "text-muted-foreground" : "text-warning"
                  }
                >
                  {t(`results.invitation.${result.invitation}`)}
                </p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function toFormData(file: File, fields: Record<string, unknown> = {}) {
  const formData = new FormData();
  formData.set("payslipFile", file);
  for (const [name, value] of Object.entries(fields)) formData.set(name, JSON.stringify(value));
  return formData;
}

/** A server action that never arrives rejects, which would otherwise take the whole page down. */
async function call<T>(
  action: () => Promise<T>,
  t: ReturnType<typeof useTranslations<"Payslips">>,
): Promise<T | { status: "error"; message: string }> {
  try {
    return await action();
  } catch {
    return { status: "error", message: t("errors.batchFailed") };
  }
}
