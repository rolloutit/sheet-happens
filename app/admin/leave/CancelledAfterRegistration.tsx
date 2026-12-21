"use client";

import { Undo2 } from "lucide-react";
import { useTransition } from "react";

import { notify } from "@/src/components/sheet/Toast";
import { Button } from "@/src/components/ui/Button";
import { formatDateTime } from "@/src/lib/formatting";
import { useLeaveText } from "@/app/leave/use-leave-labels";
import { dismissHrCancellationsAction } from "./actions";

export type CancelledLeaveRow = {
  id: string;
  memberName: string;
  kind: "vacation" | "sick";
  dayPart: "FULL" | "MORNING" | "AFTERNOON";
  startDate: string;
  endDate: string;
  deletedAt: string;
};

/**
 * Leave that HR had already entered into their own system and that was deleted afterwards: HR has
 * to undo it there. Each stays listed until an admin marks it handled.
 */
export function CancelledAfterRegistration({ rows }: { rows: CancelledLeaveRow[] }) {
  const text = useLeaveText();
  const { t, locale } = text;
  const [pending, startAction] = useTransition();
  if (rows.length === 0) return null;

  const dismiss = (leaveIds: string[]) =>
    startAction(async () => {
      const result = await dismissHrCancellationsAction({ leaveIds });
      notify(result.status === "success" ? "success" : "error", result.message);
    });

  return (
    <section
      aria-labelledby="leave-cancelled-heading"
      className="grid gap-3 rounded-[var(--radius-lg)] border border-warning/45 bg-warning-soft px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="leave-cancelled-heading" className="font-ui text-sm font-semibold text-foreground">
          {t("admin.cancelled.title", { count: rows.length })}
        </h2>
        {rows.length > 1 ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => dismiss(rows.map(({ id }) => id))}
          >
            {t("admin.cancelled.dismissAll")}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{t("admin.cancelled.hint")}</p>
      <ul className="grid gap-2">
        {rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              <span className="font-medium text-foreground">{row.memberName}</span>
              {" · "}
              {t(`kinds.${row.kind}`)}, {text.range(row)}
              <span className="block text-xs text-muted-foreground">
                {t("admin.cancelled.deletedAt", { date: formatDateTime(row.deletedAt, locale) })}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="soft"
              disabled={pending}
              onClick={() => dismiss([row.id])}
            >
              <Undo2 aria-hidden="true" />
              {t("admin.cancelled.dismiss")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
