"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";

import { getContractsToMakeAction } from "@/app/admin/contracts/actions";
import { ContractOffer } from "@/app/admin/contracts/ContractOffer";
import type { ContractRow } from "@/app/admin/contracts/contract-rows";
import {
  PayChangeDialog,
  type PayChangeResult,
  type PayChangeState,
} from "@/src/components/sheet/PayChangeDialog";
import type { SelectOption } from "@/src/lib/member-preferences";
import type { ChangePayInput } from "@/src/server/client-billing";
import { changePayAction, getPayChangeContextAction } from "./client-billing-actions";

export type PayChangeTarget = {
  memberId: string;
  memberName: string;
  assignmentId?: string;
  /** Opens on the salary that starts on this day, to give what it replaced. */
  salaryFrom?: string;
};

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
      key={`${target.memberId}:${target.assignmentId ?? ""}:${target.salaryFrom ?? ""}`}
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
  const [toMake, setToMake] = useState<ContractRow[]>([]);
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
      // An employee's hourly rate needs no document, a contractor has no salary: it is one or the other.
      const [kind, change] = input.salary
        ? (["amendment", input.salary] as const)
        : (["order", input.internal] as const);
      // The change is saved either way: what cannot be offered now is on the rates page.
      const missing = change
        ? await getContractsToMakeAction(kind, memberId, change.validFrom).catch(() => null)
        : null;
      if (missing?.status === "success" && missing.data.length > 0) setToMake(missing.data);
      else onClose();
    });
  }

  if (toMake.length > 0) return <ContractOffer rows={toMake} onClose={onClose} />;

  return (
    <PayChangeDialog
      open
      memberName={target.memberName}
      state={state}
      currencyOptions={currencyOptions}
      initialAssignmentId={assignmentId}
      initialSalaryFrom={target.salaryFrom}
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
