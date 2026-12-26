"use client";

import { FileText } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import {
  SalaryProposalsDialog,
  type SalaryProposalsState,
} from "@/src/components/sheet/SalaryProposalsDialog";
import { Button } from "@/src/components/ui/Button";
import type { FirstSalary } from "@/src/server/salaries/payslip-salaries";
import { getSalaryProposalsAction, saveFirstSalariesAction } from "./client-billing-actions";

/** Says how many employees have no base salary, and offers to take it from their payslips. */
export function PayslipSalariesLauncher({
  missing,
  onOpen,
  onSaved,
}: {
  missing: number;
  onOpen: () => void;
  onSaved: (message: string) => void;
}) {
  const t = useTranslations("ClientBilling.payslipSalaries");
  const [open, setOpen] = useState(false);

  return (
    <>
      {missing > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-accent-line bg-accent-soft px-4 py-3">
          <p className="min-w-[min(16rem,100%)] flex-1 text-sm text-foreground">
            {t("notice", { count: missing })}
          </p>
          <Button
            type="button"
            size="sm"
            icon={FileText}
            onClick={() => {
              onOpen();
              setOpen(true);
            }}
          >
            {t("open")}
          </Button>
        </div>
      ) : null}
      {/* Mounted on opening: it reads every payslip then, and never for the page itself. */}
      {open ? (
        <OpenProposals
          onClose={() => setOpen(false)}
          onSaved={(message) => {
            setOpen(false);
            onSaved(message);
          }}
        />
      ) : null}
    </>
  );
}

function OpenProposals({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const router = useRouter();
  const [state, setState] = useState<SalaryProposalsState>({ status: "loading" });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    void load().then((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
    };
  }, []);

  function save(salaries: FirstSalary[]) {
    setError(null);
    startTransition(async () => {
      const saved = await saveFirstSalariesAction(salaries);
      if (saved.status === "error") {
        setError(saved.message);
        return;
      }
      router.refresh();
      onSaved(saved.message);
    });
  }

  return (
    <SalaryProposalsDialog
      open
      state={state}
      pending={pending}
      error={error}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      onRetry={() => {
        setState({ status: "loading" });
        void load().then(setState);
      }}
      onSave={save}
    />
  );
}

async function load(): Promise<SalaryProposalsState> {
  const loaded = await getSalaryProposalsAction();
  return loaded.status === "success" ? { status: "ready", proposals: loaded.data } : loaded;
}
