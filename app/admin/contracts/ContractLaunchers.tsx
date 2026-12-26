"use client";

import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";

import {
  ContractDetailsDialog,
  type ContractDetailsState,
} from "@/src/components/sheet/ContractDetailsDialog";
import { SignedCopyDialog } from "@/src/components/sheet/SignedCopyDialog";
import { usePayLabel } from "@/src/i18n/pay-label";
import { formatDateLabel } from "@/src/lib/formatting";
import type { ContractDetailsInput } from "@/src/server/contracts";
import {
  createContractAction,
  getContractDetailsAction,
  saveContractDetailsAction,
  uploadSignedCopyAction,
} from "./actions";
import { subjectName, type ContractRow, type ContractSubject } from "./contract-rows";

export const contractRoute = (documentId: string) => `/admin/contracts/${documentId}` as Route;
export const signedCopyHref = (documentId: string) => `/admin/contracts/${documentId}/signed`;

/**
 * "Create order" or "Create amendment": asks for the details nobody has given yet, then opens the
 * editor. With nothing missing it goes straight there.
 */
export function ContractStarter({
  subject,
  onClose,
}: {
  subject: ContractSubject;
  onClose: () => void;
}) {
  const t = useTranslations("Contracts.details");
  const router = useRouter();
  const { memberId, assignmentId } = subject;
  const { effectiveFrom } = subject.pay;
  const [state, setState] = useState<ContractDetailsState>({ status: "loading" });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  /** Opens the editor, or answers with why it could not. */
  const create = useCallback(async () => {
    const created = await createContractAction({ memberId, assignmentId }, effectiveFrom);
    if (created.status === "error") return created.message;
    router.push(contractRoute(created.data.id));
    return null;
  }, [memberId, assignmentId, effectiveFrom, router]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const loaded = await getContractDetailsAction({ memberId, assignmentId });
      if (!active) return;
      if (loaded.status === "error") setState(loaded);
      else if (loaded.data.missing.length > 0) setState({ status: "ready", form: loaded.data });
      else {
        const message = await create();
        if (active && message) setState({ status: "error", message });
      }
    })();
    return () => {
      active = false;
    };
  }, [memberId, assignmentId, create]);

  function submit(fields: ContractDetailsInput) {
    setError(null);
    startTransition(async () => {
      const saved = await saveContractDetailsAction({ memberId, assignmentId }, fields);
      setError(saved.status === "error" ? saved.message : await create());
    });
  }

  return (
    <ContractDetailsDialog
      open
      kind={subject.kind}
      mode="missing"
      subject={subjectName(subject)}
      state={state}
      submitLabel={t("saveAndContinue")}
      pending={pending}
      error={error}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSubmit={submit}
    />
  );
}

/** Everything the documents know about the parties and the project, for a correction. */
export function ContractDetailsEditor({
  row,
  onClose,
  onSaved,
}: {
  row: ContractRow;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { memberId, assignmentId } = row;
  const [state, setState] = useState<ContractDetailsState>({ status: "loading" });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void getContractDetailsAction({ memberId, assignmentId }).then((loaded) => {
      if (!active) return;
      setState(loaded.status === "error" ? loaded : { status: "ready", form: loaded.data });
    });
    return () => {
      active = false;
    };
  }, [memberId, assignmentId]);

  return (
    <ContractDetailsDialog
      open
      kind={row.kind}
      mode="all"
      subject={subjectName(row)}
      state={state}
      pending={pending}
      error={error}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSubmit={(fields) => {
        setError(null);
        startTransition(async () => {
          const saved = await saveContractDetailsAction({ memberId, assignmentId }, fields);
          if (saved.status === "error") {
            setError(saved.message);
            return;
          }
          onSaved(saved.message ?? "");
          onClose();
        });
      }}
    />
  );
}

/** Sends a signed PDF and shows the page with it. */
export function useSignedCopyUpload({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  /** `target` says which document it belongs to, in the fields the action reads. */
  function upload(file: File, target: Record<string, string>) {
    const formData = new FormData();
    formData.set("file", file);
    formData.set("amountConfirmed", "on");
    for (const [key, value] of Object.entries(target)) formData.set(key, value);
    setError(null);
    startTransition(async () => {
      const saved = await uploadSignedCopyAction(formData);
      if (saved.status === "error") {
        setError(saved.message);
        return;
      }
      router.refresh();
      onSaved(saved.message ?? "");
      onClose();
    });
  }

  return { error, pending, upload };
}

/** The signed PDF of a document made here (`documentId`) or somewhere else. */
export function SignedCopyUpload({
  subject,
  documentId,
  onClose,
  onSaved,
}: {
  subject: ContractSubject;
  documentId?: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const locale = useLocale();
  const payLabel = usePayLabel();
  const { error, pending, upload } = useSignedCopyUpload({ onClose, onSaved });

  function submit(file: File) {
    const { memberId, assignmentId, pay } = subject;
    if (documentId) upload(file, { documentId });
    else
      upload(file, { ...(assignmentId ? { assignmentId } : { memberId }), day: pay.effectiveFrom });
  }

  return (
    <SignedCopyDialog
      open
      kind={subject.kind}
      subject={subjectName(subject)}
      pay={payLabel(subject.kind, subject.pay)}
      date={formatDateLabel(subject.pay.effectiveFrom, locale)}
      pending={pending}
      error={error}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSubmit={submit}
    />
  );
}
