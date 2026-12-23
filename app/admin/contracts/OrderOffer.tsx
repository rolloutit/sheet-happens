"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/src/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { formatDateLabel, formatRate } from "@/src/lib/formatting";
import type { OrderStatusRow } from "@/src/server/contracts";
import { orderRoute, OrderStarter, SignedOrderUpload } from "./OrderLaunchers";

/**
 * The question after a pay change: an order now, a signed one that is already there, or neither.
 * A default rate can change several projects at once, and each has an order of its own.
 */
export function OrderOffer({ rows, onClose }: { rows: OrderStatusRow[]; onClose: () => void }) {
  const t = useTranslations("Contracts.offer");
  const tOrders = useTranslations("Contracts.orders");
  const locale = useLocale();
  const [left, setLeft] = useState(rows);
  const [active, setActive] = useState<{ row: OrderStatusRow; as: "create" | "upload" } | null>(
    null,
  );
  const [message, setMessage] = useState<string | null>(null);

  if (active?.as === "create") {
    return <OrderStarter subject={active.row} onClose={() => setActive(null)} />;
  }
  if (active) {
    return (
      <SignedOrderUpload
        subject={active.row}
        onClose={() => setActive(null)}
        onSaved={(saved) => {
          const others = left.filter((row) => row !== active.row);
          setLeft(others);
          setMessage(saved);
          if (others.length === 0) onClose();
        }}
      />
    );
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {t("description", { name: left[0]?.memberName ?? "" })}
          </DialogDescription>
        </DialogHeader>
        {message ? <ResultBanner tone="success">{message}</ResultBanner> : null}
        <ul className="divide-y divide-border">
          {left.map((row) => {
            const nameFor = (action: string) =>
              tOrders("actionFor", { action, name: row.memberName, project: row.projectName });
            return (
              <li
                key={`${row.assignmentId}:${row.effectiveFrom}`}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="grid min-w-0 gap-1 text-sm">
                  <span className="font-ui font-semibold text-foreground">{row.projectName}</span>
                  <span className="text-muted-foreground">
                    {t("row", {
                      rate: formatRate(row.hourlyRate, row.currencyCode, locale),
                      date: formatDateLabel(row.effectiveFrom, locale),
                    })}
                  </span>
                </div>
                {row.document?.hasText ? (
                  <Button asChild size="sm" variant="soft">
                    <Link href={orderRoute(row.document.id)} aria-label={nameFor(t("newVersion"))}>
                      {t("newVersion")}
                    </Link>
                  </Button>
                ) : row.document ? null : (
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={nameFor(t("upload"))}
                      onClick={() => setActive({ row, as: "upload" })}
                    >
                      {t("upload")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      aria-label={nameFor(t("create"))}
                      onClick={() => setActive({ row, as: "create" })}
                    >
                      {t("create")}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("later")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
