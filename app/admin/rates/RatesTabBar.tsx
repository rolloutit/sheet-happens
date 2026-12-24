"use client";

import { useLayoutEffect, useRef } from "react";

import { LinkTabs, type LinkTabsProps } from "@/src/components/ui/LinkTabs";
import type { RatesTab } from "@/src/lib/rates-tabs";

type RatesTabBarProps = Pick<LinkTabsProps<RatesTab>, "label" | "items" | "current">;

/**
 * The tab bar of the page, as wide as the page. On a desktop it stays under the app header while the
 * list scrolls. The scroll position would outlive a tab change and open the next list in its middle,
 * so a change made from a scrolled list starts the next one at its top.
 */
export function RatesTabBar({ current, ...tabs }: RatesTabBarProps) {
  const startRef = useRef<HTMLDivElement>(null);
  const shownRef = useRef(current);

  useLayoutEffect(() => {
    if (shownRef.current === current) return;
    shownRef.current = current;

    const start = startRef.current;
    if (!start) return;
    const headerHeight = Number.parseFloat(getComputedStyle(start).scrollMarginTop) || 0;
    if (start.getBoundingClientRect().top < headerHeight) start.scrollIntoView({ block: "start" });
  }, [current]);

  return (
    <>
      {/* Where the bar sits before it sticks: the bar itself cannot say, its own box moves along. */}
      <div ref={startRef} className="scroll-mt-[var(--header-h)]" />
      <div className="border-b border-border bg-header backdrop-blur-[14px] lg:sticky lg:top-[var(--header-h)] lg:z-[15]">
        <div className="mx-auto w-full max-w-[58.5rem] px-4 sm:px-6 lg:px-8">
          <LinkTabs variant="bar" className="-mb-px" current={current} {...tabs} />
        </div>
      </div>
    </>
  );
}
