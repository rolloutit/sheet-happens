"use client";

import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";

import {
  OrderDetailsDialog,
  type OrderDetailsState,
} from "@/src/components/sheet/OrderDetailsDialog";
import { SignedOrderDialog } from "@/src/components/sheet/SignedOrderDialog";
import type { OrderFieldKey } from "@/src/lib/contracts";
import { formatDateLabel, formatRate } from "@/src/lib/formatting";
import type { OrderStatusRow } from "@/src/server/contracts";
import {
  createOrderAction,
  getOrderDetailsAction,
  saveOrderDetailsAction,
  uploadSignedOrderAction,
} from "./actions";

export const orderRoute = (documentId: string) => `/admin/contracts/${documentId}` as Route;
export const signedCopyHref = (documentId: string) => `/admin/contracts/${documentId}/signed`;

/** One pay on one project, as much of it as making or uploading its order takes. */
export type OrderSubject = Pick<
  OrderStatusRow,
  "assignmentId" | "effectiveFrom" | "memberName" | "projectName" | "hourlyRate" | "currencyCode"
>;

/**
 * "Create order": asks for the details nobody has given yet, then opens the editor. With nothing
 * missing it goes straight there.
 */
export function OrderStarter({ subject, onClose }: { subject: OrderSubject; onClose: () => void }) {
  const t = useTranslations("Contracts.details");
  const router = useRouter();
  const { assignmentId, effectiveFrom } = subject;
  const [state, setState] = useState<OrderDetailsState>({ status: "loading" });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  /** Opens the editor, or answers with why it could not. */
  const create = useCallback(async () => {
    const created = await createOrderAction({ assignmentId, effectiveFrom });
    if (created.status === "error") return created.message;
    router.push(orderRoute(created.data.id));
    return null;
  }, [assignmentId, effectiveFrom, router]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const loaded = await getOrderDetailsAction(assignmentId);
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
  }, [assignmentId, create]);

  function submit(fields: Partial<Record<OrderFieldKey, string>>) {
    setError(null);
    startTransition(async () => {
      const saved = await saveOrderDetailsAction(assignmentId, fields);
      setError(saved.status === "error" ? saved.message : await create());
    });
  }

  return (
    <OrderDetailsDialog
      open
      mode="missing"
      memberName={subject.memberName}
      projectName={subject.projectName}
      state={state}
      submitLabel={t("saveAndContinue")}
      pending={pending}
      error={error}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSubmit={submit}
    />
  );
}

/** Everything an order knows about the parties and the project, for a correction. */
export function OrderDetailsEditor({
  subject,
  onClose,
  onSaved,
}: {
  subject: OrderSubject;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { assignmentId } = subject;
  const [state, setState] = useState<OrderDetailsState>({ status: "loading" });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void getOrderDetailsAction(assignmentId).then((loaded) => {
      if (!active) return;
      setState(loaded.status === "error" ? loaded : { status: "ready", form: loaded.data });
    });
    return () => {
      active = false;
    };
  }, [assignmentId]);

  return (
    <OrderDetailsDialog
      open
      mode="all"
      memberName={subject.memberName}
      projectName={subject.projectName}
      state={state}
      pending={pending}
      error={error}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSubmit={(fields) => {
        setError(null);
        startTransition(async () => {
          const saved = await saveOrderDetailsAction(assignmentId, fields);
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

/** The signed PDF of an order made here (`documentId`) or somewhere else. */
export function SignedOrderUpload({
  subject,
  documentId,
  onClose,
  onSaved,
}: {
  subject: OrderSubject;
  documentId?: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(file: File) {
    const formData = new FormData();
    formData.set("file", file);
    formData.set("amountConfirmed", "on");
    if (documentId) formData.set("documentId", documentId);
    else {
      formData.set("assignmentId", subject.assignmentId);
      formData.set("effectiveFrom", subject.effectiveFrom);
    }
    setError(null);
    startTransition(async () => {
      const saved = await uploadSignedOrderAction(formData);
      if (saved.status === "error") {
        setError(saved.message);
        return;
      }
      router.refresh();
      onSaved(saved.message ?? "");
      onClose();
    });
  }

  return (
    <SignedOrderDialog
      open
      memberName={subject.memberName}
      projectName={subject.projectName}
      rate={formatRate(subject.hourlyRate, subject.currencyCode, locale)}
      date={formatDateLabel(subject.effectiveFrom, locale)}
      pending={pending}
      error={error}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSubmit={submit}
    />
  );
}
