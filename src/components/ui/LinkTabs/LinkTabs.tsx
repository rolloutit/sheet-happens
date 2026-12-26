import Link from "next/link";

import { cn } from "@/src/lib/utils";
import { LinkTabPending } from "./LinkTabPending";
import type { LinkTabsProps } from "./LinkTabs.types";
import { linkTabsVariants, linkTabVariants } from "./LinkTabs.variants";

/**
 * Tabs that are pages of their own: each one is a link, so the URL says which one is open. For panels
 * within one page use `Tabs`. On a narrow screen they wrap, so none is hidden behind a scroll.
 *
 * The tab that was clicked shows a line until its page is there.
 *
 * `bar` is for the main tabs of a page: put it in a box with a bottom border, which is the line the
 * open tab is marked on.
 */
export function LinkTabs<Id extends string>({
  label,
  items,
  current,
  variant = "pill",
  className,
}: LinkTabsProps<Id>) {
  return (
    <nav aria-label={label} className={cn(linkTabsVariants({ variant }), className)}>
      {items.map(({ id, label: text, href }) => (
        <Link
          key={id}
          href={href}
          aria-current={id === current ? "page" : undefined}
          className={linkTabVariants({ variant, active: id === current })}
        >
          {text}
          <LinkTabPending />
        </Link>
      ))}
    </nav>
  );
}
