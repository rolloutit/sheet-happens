"use client";

import { DollarSign, Info } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "@/src/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/Popover";
import type { BillableInfoProps, BillableToggleProps } from "./BillableToggle.types";
import { billableToggleVariants } from "./BillableToggle.variants";

/** The `$`, struck through when the time is not billed, so the state never rests on colour alone. */
export function BillableMark({ billable, className }: { billable: boolean; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("relative inline-grid size-4 shrink-0", className)}>
      <DollarSign className="size-full" />
      {billable ? null : (
        <span className="absolute top-1/2 left-1/2 h-[1.5px] w-[125%] -translate-x-1/2 -translate-y-1/2 -rotate-45 rounded-full bg-current" />
      )}
    </span>
  );
}

/** Whether the client is billed for this time. On unless the person switches it off. */
export function BillableToggle({
  billable,
  labels,
  variant = "icon",
  disabled = false,
  className,
  onBillableChange,
}: BillableToggleProps) {
  return (
    <button
      type="button"
      aria-pressed={billable}
      aria-label={variant === "icon" ? labels.toggle : undefined}
      title={variant === "icon" ? labels.toggle : undefined}
      disabled={disabled}
      className={cn(billableToggleVariants({ variant, billable }), className)}
      onClick={() => onBillableChange(!billable)}
    >
      <BillableMark billable={billable} />
      {variant === "labelled" ? <span>{labels.toggle}</span> : null}
    </button>
  );
}

/**
 * The explanation beside the toggle. A popover rather than a tooltip, because a tooltip never opens
 * on a tap; a mouse gets it on hover all the same, and a click keeps it open.
 */
export function BillableInfo({ labels, className }: BillableInfoProps) {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);

  function change(next: boolean) {
    pinned.current = next;
    setOpen(next);
  }

  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={labels.about}
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-[var(--duration-micro)] hover:bg-secondary hover:text-foreground",
            className,
          )}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") setOpen(true);
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse" && !pinned.current) setOpen(false);
          }}
          onClick={(event) => {
            // Already open from the hover: the click pins it instead of closing it.
            if (open && !pinned.current) {
              event.preventDefault();
              pinned.current = true;
            }
          }}
        >
          <Info className="size-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={labels.about}
        className="max-w-[calc(100vw-2rem)] text-sm leading-relaxed"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {labels.explanation}
      </PopoverContent>
    </Popover>
  );
}
