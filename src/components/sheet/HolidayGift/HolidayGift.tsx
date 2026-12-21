"use client";

import { Check, Gift, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useState } from "react";

import { Button } from "@/src/components/ui/Button";
import { cn } from "@/src/lib/utils";
import type { HolidayGiftProps, HolidayGiftState } from "./HolidayGift.types";
import { holidayGiftBoxVariants } from "./HolidayGift.variants";

const FIGURES = [
  "🎄",
  "❄️",
  "🎅",
  "⭐",
  "⛄",
  "❄️",
  "🦌",
  "🎁",
  "🔔",
  "❄️",
  "🍪",
  "🎄",
  "🧦",
  "❄️",
  "🎅",
  "⛄",
  "🎁",
  "❄️",
  "🦌",
  "⭐",
  "🕯️",
  "❄️",
  "🔔",
  "🎄",
  "❄️",
  "🎁",
  "⛄",
  "❄️",
];

/*
 * Deterministic rather than random, so server and client render the same markup and every replay
 * falls the same way. The multipliers are co-prime with the ranges, which spreads the figures
 * evenly without them lining up in columns or waves.
 */
const FALLING = FIGURES.map((figure, index) => ({
  figure,
  left: (index * 37 + 5) % 100,
  // Half the delays are negative, so the screen is already snowing when the box appears.
  delay: (((index * 0.61) % 7) - 3.5).toFixed(2),
  duration: (7 + ((index * 1.7) % 5)).toFixed(2),
  size: (1.3 + ((index * 0.37) % 1.5)).toFixed(2),
  sway: index % 2 === 0 ? "1.25rem" : "-1.25rem",
}));

function FallingFigures() {
  return (
    <div className="holiday-gift-figures" aria-hidden="true" data-testid="holiday-gift-figures">
      {FALLING.map((item, index) => (
        <span
          key={index}
          className="holiday-gift-figure"
          style={{
            left: `${item.left}%`,
            fontSize: `${item.size}rem`,
            animationDelay: `${item.delay}s`,
            animationDuration: `${item.duration}s`,
            ["--holiday-gift-sway" as string]: item.sway,
          }}
        >
          <span className="holiday-gift-figure-inner">{item.figure}</span>
        </span>
      ))}
    </div>
  );
}

/**
 * A feature handed over as a present: Christmas figures fall across the screen, a box tied with a
 * red bow waits in the middle, and unwrapping it reveals what was built. Every word comes from the
 * caller, so the component stays locale-free.
 */
export function HolidayGift({
  open,
  onOpenChange,
  wrapped,
  gift,
  actions,
  closeLabel,
  figures = "falling",
  defaultState = "wrapped",
  onUnwrap,
}: HolidayGiftProps) {
  const [state, setState] = useState<HolidayGiftState>(defaultState);
  const [wasOpen, setWasOpen] = useState(open);

  // Each opening starts from the beginning, so a replay unwraps the box again. Adjusted during
  // render rather than in an effect, because `open` is controlled and the caller may open it
  // without Radix ever calling `onOpenChange(true)`.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setState(defaultState);
  }

  function unwrap() {
    setState("unwrapped");
    onUnwrap?.();
  }

  const isWrapped = state === "wrapped";

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 overflow-hidden bg-scrim backdrop-blur-[2px]">
          {figures === "falling" ? <FallingFigures /> : null}
        </DialogPrimitive.Overlay>
        <DialogPrimitive.Content
          className="fixed left-1/2 top-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-5 overflow-y-auto rounded-[var(--radius-xl)] border border-border bg-popover p-5 text-popover-foreground shadow-panel sm:p-6"
          data-state-gift={state}
        >
          <div className={holidayGiftBoxVariants({ state })} aria-hidden="true">
            <span className="holiday-gift-ribbon holiday-gift-ribbon--vertical" />
            <span className="holiday-gift-ribbon holiday-gift-ribbon--horizontal" />
            <span className="holiday-gift-bow">
              <span className="holiday-gift-bow-loop holiday-gift-bow-loop--left" />
              <span className="holiday-gift-bow-loop holiday-gift-bow-loop--right" />
              <span className="holiday-gift-bow-tail holiday-gift-bow-tail--left" />
              <span className="holiday-gift-bow-tail holiday-gift-bow-tail--right" />
              <span className="holiday-gift-bow-knot" />
            </span>
            <span className="holiday-gift-glow" />
            {isWrapped ? null : <span className="holiday-gift-surprise">🎄</span>}
          </div>

          {isWrapped ? (
            <div className="grid gap-3 text-center">
              <p className="font-ui text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                {wrapped.eyebrow}
              </p>
              <DialogPrimitive.Title className="text-2xl font-semibold tracking-tight">
                {wrapped.title}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="text-sm leading-6 text-muted-foreground">
                {wrapped.body}
              </DialogPrimitive.Description>
              <div className="flex justify-center pt-1">
                <Button variant="cta" size="lg" icon={Gift} onClick={unwrap} autoFocus>
                  {wrapped.unwrapLabel}
                </Button>
              </div>
            </div>
          ) : (
            <div className="holiday-gift-reveal grid gap-4">
              <div className="grid gap-2">
                <DialogPrimitive.Title className="text-2xl font-semibold tracking-tight">
                  {gift.title}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="text-sm leading-6 text-muted-foreground">
                  {gift.body}
                </DialogPrimitive.Description>
              </div>
              <ul className="grid gap-2.5">
                {gift.highlights.map((highlight) => (
                  <li key={highlight} className="flex gap-3 text-sm leading-6">
                    <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-success-soft text-success">
                      <Check className="size-3.5" aria-hidden="true" />
                    </span>
                    <span>{highlight}</span>
                  </li>
                ))}
              </ul>
              <p className="font-ui text-sm font-semibold">{gift.signature}</p>
              {actions ? (
                <div className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")}>
                  {actions}
                </div>
              ) : null}
            </div>
          )}

          <DialogPrimitive.Close className="absolute right-3 top-3 rounded-[var(--radius-pill)] bg-popover/80 p-1.5 text-muted-foreground transition hover:bg-secondary hover:text-foreground">
            <X className="size-4" aria-hidden="true" />
            <span className="sr-only">{closeLabel}</span>
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
