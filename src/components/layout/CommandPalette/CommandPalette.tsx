"use client";

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";

import { Badge } from "@/src/components/ui/Badge";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/src/components/ui/Command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/src/components/ui/Dialog";
import { rankMatches } from "@/src/lib/search-match";
import { cn } from "@/src/lib/utils";
import type { CommandPaletteItem, CommandPaletteProps } from "./CommandPalette.types";

/** Long enough to skip the requests between two keystrokes, short enough not to be waited for. */
const SEARCH_DELAY_MS = 150;

/**
 * The `⌘K` dialog: one field over a ranked, grouped list.
 *
 * Presentational. It neither knows what an item does nor listens for the chord; the app shell does
 * both. The body mounts with the dialog, which is what empties the field on every opening.
 */
export function CommandPalette<T extends CommandPaletteItem>({
  open,
  onOpenChange,
  className,
  ...body
}: CommandPaletteProps<T>) {
  const openedFrom = useRef<HTMLElement | null>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeLabel={body.labels.close}
        // Held near the top rather than centred: a shrinking list must not move the field.
        className={cn("top-[10vh] max-w-2xl translate-y-0 gap-0 p-0", className)}
        onOpenAutoFocus={() => {
          openedFrom.current = document.activeElement as HTMLElement | null;
        }}
        onCloseAutoFocus={(event) => {
          // There is no trigger for Radix to return to, and the command may have opened a dialog
          // that holds the focus by now. Only a focus nobody took goes back where it came from.
          event.preventDefault();
          const unclaimed = !document.activeElement || document.activeElement === document.body;
          if (unclaimed && openedFrom.current?.isConnected) openedFrom.current.focus();
        }}
      >
        <DialogTitle className="sr-only">{body.labels.title}</DialogTitle>
        <DialogDescription className="sr-only">{body.labels.description}</DialogDescription>
        <PaletteBody {...body} close={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function PaletteBody<T extends CommandPaletteItem>({
  items,
  search,
  labels,
  newTabKeys = "⌘↵",
  close,
  onSelect,
}: Omit<CommandPaletteProps<T>, "open" | "onOpenChange" | "className"> & { close: () => void }) {
  const [query, setQuery] = useState("");
  const typed = query.trim();
  const matches = typed ? rankMatches(items, query) : items.filter((item) => !item.searchOnly);
  const found = useFoundItems(typed, search);
  const shown = [...matches, ...found.items];
  const total = shown.filter((item) => !item.onward).length;
  const failure = found.failed ? labels.failed : "";

  function isDisabled(item: T) {
    // Rows of the previous text stay until the next ones arrive, but Enter must not open them.
    return item.disabled || (found.pending && found.items.includes(item));
  }

  function select(item: T, newTab = false) {
    if (isDisabled(item)) return;
    close();
    onSelect(item, { newTab: newTab && Boolean(item.href) });
  }

  /* cmdk reports a selection without the event behind it, so the modifier has to be caught first. */
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;

    event.preventDefault();
    const active = event.currentTarget.querySelector('[cmdk-item][aria-selected="true"]');
    const item = shown.find(({ id }) => id === active?.getAttribute("data-command-id"));
    if (item) select(item, true);
  }

  function handleClickCapture(event: MouseEvent, item: T) {
    if (!item.href || !(event.metaKey || event.ctrlKey)) return;

    event.stopPropagation();
    select(item, true);
  }

  return (
    <Command
      // The list below is already matched and ranked; cmdk only moves the selection.
      shouldFilter={false}
      label={labels.search}
      className="p-3"
      onKeyDown={handleKeyDown}
    >
      {/* Clear of the dialog's close button. */}
      <div className="pr-9">
        <CommandInput placeholder={labels.search} value={query} onValueChange={setQuery} />
      </div>
      <p
        role="status"
        className={cn(
          total > 0 ? "sr-only" : "px-3 pb-6 pt-8 text-center text-sm text-muted-foreground",
        )}
      >
        {total > 0
          ? `${labels.resultCount(total)} ${failure}`
          : found.pending
            ? labels.searching
            : failure || labels.empty}
      </p>
      <CommandList label={labels.results} className="max-h-[min(26rem,55vh)]">
        {[
          ...groupItems(matches, "item"),
          // Keyed by the text they were found for: cmdk only selects a row that has just appeared.
          ...groupItems(found.items, `found:${found.query}`),
        ].map(({ key, heading, items: groupedItems }) => (
          <CommandGroup key={key} heading={heading}>
            {groupedItems.map((item) => {
              const Icon = item.icon;

              return (
                <CommandItem
                  key={item.id}
                  value={item.id}
                  data-command-id={item.id}
                  disabled={isDisabled(item)}
                  onClickCapture={(event) => handleClickCapture(event, item)}
                  onSelect={() => select(item)}
                >
                  {Icon ? (
                    <Icon className="size-4 shrink-0 text-accent" aria-hidden="true" />
                  ) : (
                    <span className="size-4 shrink-0" />
                  )}
                  <span className="min-w-0 truncate font-medium">{item.label}</span>{" "}
                  {item.description ? (
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {item.description}
                    </span>
                  ) : null}{" "}
                  {item.badge ? <Badge className="shrink-0 py-0.5">{item.badge}</Badge> : null}
                  {item.shortcut ? <Keys className="ml-auto">{item.shortcut}</Keys> : null}
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
      </CommandList>
      {/* The status above already says it to a screen reader. */}
      {total > 0 && (failure || (found.pending && found.items.length === 0)) ? (
        <p aria-hidden="true" className="px-3 py-2 text-xs text-muted-foreground">
          {failure || labels.searching}
        </p>
      ) : null}
      <div
        aria-hidden="true"
        className="mt-2 hidden gap-4 border-t border-border px-3 pt-3 text-xs text-muted-foreground md:flex"
      >
        <span>
          <Keys>↑↓</Keys> {labels.hints.move}
        </span>
        <span>
          <Keys>↵</Keys> {labels.hints.open}
        </span>
        <span>
          <Keys>{newTabKeys}</Keys> {labels.hints.newTab}
        </span>
      </div>
    </Command>
  );
}

function Keys({ className, children }: { className?: string; children: string }) {
  return (
    <kbd
      className={cn(
        "shrink-0 rounded bg-secondary px-1.5 py-0.5 font-ui text-[10px] font-semibold text-muted-foreground",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** What `search` finds for the text, a moment after the typing pauses. */
function useFoundItems<T extends CommandPaletteItem>(
  typed: string,
  search: CommandPaletteProps<T>["search"],
) {
  const [found, setFound] = useState<{ query: string; items: readonly T[]; failed: boolean }>({
    query: "",
    items: [],
    failed: false,
  });
  // The caller's function is a new one on every render; only new text is a reason to ask again.
  const runSearch = useEffectEvent((query: string, signal: AbortSignal) => search?.(query, signal));

  useEffect(() => {
    if (!typed) return;

    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      try {
        const items = (await runSearch(typed, controller.signal)) ?? [];
        if (!controller.signal.aborted) setFound({ query: typed, items, failed: false });
      } catch {
        if (!controller.signal.aborted) setFound({ query: typed, items: [], failed: true });
      }
    }, SEARCH_DELAY_MS);

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [typed]);

  if (!search || !typed) return { query: "", items: [], failed: false, pending: false };

  const pending = found.query !== typed;
  return { ...found, failed: found.failed && !pending, pending };
}

/** Groups in order of their best item, so the first row on screen is always the best match. */
function groupItems<T extends CommandPaletteItem>(items: readonly T[], keyPrefix: string) {
  const groups = new Map<string, { key: string; heading: string; items: T[] }>();

  for (const item of items) {
    const group = groups.get(item.group);
    if (group) group.items.push(item);
    else {
      groups.set(item.group, {
        key: `${keyPrefix}:${item.group}`,
        heading: item.group,
        items: [item],
      });
    }
  }

  return [...groups.values()];
}
