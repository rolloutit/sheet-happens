"use client";

import { useLinkStatus } from "next/link";

import { cn } from "@/src/lib/utils";

/**
 * Says that the click on the tab around it was taken and its page is on the way. It takes no room, and
 * waits a moment first, so a page that is there at once does not flash. It has the colour of the text,
 * because the open tab can be clicked too, and that one is filled with the primary colour.
 */
export function LinkTabPending() {
  const { pending } = useLinkStatus();

  return (
    <span
      aria-hidden="true"
      data-pending={pending || undefined}
      className={cn(
        "pointer-events-none absolute inset-x-4 bottom-1 h-0.5 opacity-0",
        pending && "opacity-100 transition-opacity delay-100",
      )}
    >
      <span className={cn("block h-full rounded-full bg-current", pending && "animate-pulse")} />
    </span>
  );
}
