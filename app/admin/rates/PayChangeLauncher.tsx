"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";

import {
  PayChangeDialog,
  type PayChangeResult,
  type PayChangeState,
} from "@/src/components/sheet/PayChangeDialog";
import type { SelectOption } from "@/src/lib/member-preferences";
import type { ChangePayInput } from "@/src/server/client-billing";
import { changePayAction, getPayChangeContextAction } from "./client-billing-actions";

export type PayChangeTarget = { memberId: string; memberName: string; assignmentId?: string };

/**
 * The "Change pay" dialog with its data. Every page that opens it only says for whom: the rates
 * are fetched on opening, so they are never part of the page that lists the people.
 */
export function PayChangeLauncher({
  target,
  currencyOptions,
  onClose,
  onSaved,
}: {
  target: PayChangeTarget | null;
  currencyOptions: readonly SelectOption[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  // Remounted per target, so one person's rates can never flash under another's name.
  return target ? (
    <OpenPayChange
      key={`${target.memberId}:${target.assignmentId ?? ""}`}
      target={target}
      currencyOptions={currencyOptions}
      onClose={onClose}
      onSaved={onSaved}
    />
  ) : null;
}

function OpenPayChange({
  target,
  currencyOptions,
  onClose,
  onSaved,
}: {
  target: PayChangeTarget;
  currencyOptions: readonly SelectOption[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { memberId, assignmentId } = target;
  const router = useRouter();
  const [state, setState] = useState<PayChangeState>({ status: "loading" });
  const [result, setResult] = useState<PayChangeResult | null>(null);
  const [pending, startTransition] = useTransition();

  const load = useCallback(async (): Promise<PayChangeState> => {
    const loaded = await getPayChangeContextAction(memberId, assignmentId);
    return loaded.status === "success" ? { status: "ready", context: loaded.data } : loaded;
  }, [memberId, assignmentId]);

  useEffect(() => {
    let active = true;
    void load().then((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
    };
  }, [load]);

  function save(input: ChangePayInput) {
    setResult(null);
    startTransition(async () => {
      const saved = await changePayAction(input);
      if (saved.status === "error") {
        setResult(saved);
        return;
      }
      router.refresh();
      onSaved(saved.message);
      onClose();
    });
  }

  return (
    <PayChangeDialog
      open
      memberName={target.memberName}
      state={state}
      currencyOptions={currencyOptions}
      initialAssignmentId={assignmentId}
      pending={pending}
      result={result}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      onRetry={() => {
        setState({ status: "loading" });
        void load().then(setState);
      }}
      onSubmit={save}
    />
  );
}
