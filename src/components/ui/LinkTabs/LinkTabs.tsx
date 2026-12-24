import Link from "next/link";

import { cn } from "@/src/lib/utils";
import type { LinkTabsProps } from "./LinkTabs.types";

/**
 * Tabs that are pages of their own: each one is a link, so the URL says which one is open. For panels
 * within one page use `Tabs`. On a narrow screen they wrap, so none is hidden behind a scroll.
 */
export function LinkTabs<Id extends string>({
  label,
  items,
  current,
  className,
}: LinkTabsProps<Id>) {
  return (
    <nav
      aria-label={label}
      className={cn(
        "inline-flex max-w-full flex-wrap justify-self-start rounded-[1.375rem] bg-secondary p-1",
        className,
      )}
    >
      {items.map(({ id, label: text, href }) => (
        <Link
          key={id}
          href={href}
          aria-current={id === current ? "page" : undefined}
          className={cn(
            "inline-flex min-h-9 items-center rounded-[var(--radius-pill)] px-4 font-body text-sm font-semibold transition",
            id === current
              ? "bg-primary text-primary-foreground shadow-soft"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {text}
        </Link>
      ))}
    </nav>
  );
}
