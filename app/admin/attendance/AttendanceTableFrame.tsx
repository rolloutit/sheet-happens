"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

type HeaderSize = { height: number; tableWidth: number; columns: number[] };

/**
 * The table's horizontal scroller, with the names kept on screen while the page scrolls past them.
 *
 * `position: sticky` on the `<thead>` cannot do this: the scroller that lets a wide table move
 * sideways is also the box a sticky header would stick to, and that box never scrolls vertically.
 * So once the real header has left the screen, a copy of it sticks under the app header instead,
 * with the measured column widths and the scroller's horizontal position. The copy is hidden from
 * assistive technology and the tab order; the real header stays the table's only one.
 */
export function AttendanceTableFrame({
  names,
  children,
}: {
  names: string[];
  children: ReactNode;
}) {
  const t = useTranslations("Attendance");
  const frameRef = useRef<HTMLDivElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<HeaderSize | null>(null);
  const [stuck, setStuck] = useState(false);

  const syncStuck = useCallback(() => {
    const frame = frameRef.current;
    const sticky = stickyRef.current;
    if (!frame || !sticky) return;
    // The sticky box sits at the frame's top until sticking pushes it down.
    setStuck(sticky.getBoundingClientRect().top - frame.getBoundingClientRect().top > 0.5);
  }, []);

  const syncLeft = useCallback(() => {
    if (copyRef.current && scrollerRef.current) {
      copyRef.current.scrollLeft = scrollerRef.current.scrollLeft;
    }
  }, []);

  // Column widths follow the content of every row, so each header cell is watched, not the window.
  const columnKey = names.join("\n");
  useEffect(() => {
    const table = scrollerRef.current?.querySelector("table");
    const head = table?.tHead;
    if (!table || !head) return;
    const cells = Array.from(head.rows[0]?.cells ?? []);

    const observer = new ResizeObserver(() => {
      setSize({
        height: head.getBoundingClientRect().height,
        tableWidth: table.getBoundingClientRect().width,
        columns: cells.map((cell) => cell.getBoundingClientRect().width),
      });
      syncStuck();
    });
    for (const cell of cells) observer.observe(cell);
    return () => observer.disconnect();
  }, [columnKey, syncStuck]);

  // Captured on the window because the page scrolls in the shell's pane on a wide screen and in the
  // document on a narrow one; scroll events do not bubble.
  useEffect(() => {
    window.addEventListener("scroll", syncStuck, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", syncStuck, { capture: true });
  }, [syncStuck]);

  // The copy mounts scrolled to the left; line it up before it is painted.
  useLayoutEffect(syncLeft, [stuck, size, syncLeft]);

  const height = size?.height ?? 0;

  return (
    // `min-w-0`: as a grid item it would otherwise grow to the table's width and widen the page.
    <div ref={frameRef} className="min-w-0">
      {/* Takes the header's height back with a negative margin, so it adds no space of its own and
          leaves with the table's last row instead of hanging below it. */}
      <div
        ref={stickyRef}
        aria-hidden="true"
        className="sticky top-[var(--header-h)] z-[15]"
        style={{ height, marginBottom: -height }}
      >
        {stuck && size ? (
          <div
            ref={copyRef}
            data-testid="attendance-sticky-header"
            className="overflow-hidden border-x border-b border-border bg-card shadow-sm"
          >
            <div
              className="flex items-center bg-secondary/60 text-left text-xs text-muted-foreground"
              style={{ width: size.tableWidth, height }}
            >
              <div
                className="sticky left-0 z-10 flex h-full shrink-0 items-center bg-secondary px-3 font-medium"
                style={{ width: size.columns[0] }}
              >
                {t("table.date")}
              </div>
              {names.map((name, index) => (
                <div
                  key={index}
                  className="shrink-0 px-3"
                  style={{ width: size.columns[index + 1] }}
                >
                  <MemberLink name={name} tabIndex={-1} />
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      <div
        ref={scrollerRef}
        onScroll={syncLeft}
        className="overflow-x-auto rounded-[var(--radius-lg)] border border-border bg-card"
      >
        {children}
      </div>
    </div>
  );
}

/** A person's name in the header, linking to them on the People page. */
export function MemberLink({ name, tabIndex }: { name: string; tabIndex?: number }) {
  const t = useTranslations("Attendance");

  return (
    <a
      href={`/admin/people?q=${encodeURIComponent(name)}`}
      title={t("table.openMember", { name })}
      tabIndex={tabIndex}
      className="font-medium text-foreground underline-offset-2 hover:underline"
    >
      {name}
    </a>
  );
}
