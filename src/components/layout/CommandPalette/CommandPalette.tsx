"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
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
  recent,
  openInside,
  labels,
  newTabKeys = "⌘↵",
  close,
  onSelect,
}: Omit<CommandPaletteProps<T>, "open" | "onOpenChange" | "className"> & { close: () => void }) {
  const [query, setQuery] = useState("");
  // Ours rather than cmdk's: on its own that selects a first row only when the text changes.
  const [selected, setSelected] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** The row just stepped out of, until the next key, pointer move or change of the text. */
  const returnedTo = useRef<string | null>(null);
  const { level, depth, stepIn, stepOut } = useLevels(openInside, setSelected);
  const typed = query.trim();
  const listed = level ? (level.items ?? []) : items;
  const matches = typed ? rankMatches(listed, query) : listed.filter((item) => !item.searchOnly);
  const lately = useRecentItems(recent, (first) => {
    if (level || typed) return;
    // They come on top, so the selection goes up with them, unless somebody has moved it.
    if (!selected || selected === firstEnabled(matches)?.id) setSelected(first);
  });
  // Inside an item the field only filters what is listed there.
  const found = useFoundItems(level ? "" : typed, search);
  const showsRecent = !level && !typed;
  const recentItems = showsRecent ? lately.items : [];
  const shown = [...recentItems, ...matches, ...found.items];
  const total = shown.filter((item) => !item.onward).length;
  const pending = level ? !level.items && !level.failed : found.pending;
  const failure = level?.failed ? labels.insideFailed : found.failed ? labels.failed : "";
  const canStepIn = Boolean(openInside) && shown.some((item) => item.hasInside);

  const keepReturnedRow = useEffectEvent(() => {
    const id = returnedTo.current;
    if (id && id !== selected && shown.some((item) => item.id === id)) setSelected(id);
  });
  // The text that comes back makes cmdk select its first row, after `goBack` has chosen this one.
  useLayoutEffect(() => keepReturnedRow(), [selected]);

  function letGoOfReturn() {
    returnedTo.current = null;
  }

  function isDisabled(item: T) {
    // Rows of the previous text stay until the next ones arrive, but Enter must not open them.
    return item.disabled || (found.pending && found.items.includes(item));
  }

  function select(item: T, newTab = false) {
    if (isDisabled(item)) return;
    close();
    onSelect(item, { newTab: newTab && Boolean(item.href) });
  }

  function lookInside(item: T) {
    if (!openInside || !item.hasInside || isDisabled(item)) return false;
    stepIn(item, query);
    setQuery("");
    field.current?.focus();
    return true;
  }

  function goBack() {
    if (!level) return;
    stepOut();
    returnedTo.current = level.item.id;
    setSelected(level.item.id);
    // The search it was found with, so the next result is one key away.
    setQuery(level.outerQuery);
    field.current?.focus();
  }

  function activeItem() {
    const active = list.current?.querySelector('[cmdk-item][aria-selected="true"]');
    return shown.find(({ id }) => id === active?.getAttribute("data-command-id"));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const modified = event.metaKey || event.ctrlKey;
    letGoOfReturn();

    // cmdk reports a selection without the event behind it, so the modifier has to be caught first.
    if (event.key === "Enter" && modified) {
      event.preventDefault();
      const item = activeItem();
      if (item) select(item, true);
      return;
    }

    if (event.target !== field.current || event.nativeEvent.isComposing) return;
    if (modified || event.altKey || event.shiftKey) return;

    if (event.key === "Tab") {
      // On any other row it goes on to the close button, as in every dialog.
      const item = activeItem();
      if (item && lookInside(item)) event.preventDefault();
    } else if (event.key === "Backspace" && level && !query && !event.repeat) {
      // Not while the key is held: that is still clearing the text.
      event.preventDefault();
      goBack();
    }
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
      value={selected}
      onValueChange={setSelected}
      label={labels.search}
      className="p-3"
      onKeyDown={handleKeyDown}
      onPointerMoveCapture={letGoOfReturn}
    >
      {/* Clear of the dialog's close button. */}
      <div className="flex items-center gap-2 pr-9">
        {level ? (
          <button
            type="button"
            aria-label={labels.back(level.item.label)}
            className="flex h-9 min-w-0 max-w-[45%] shrink-0 items-center gap-1 rounded-[var(--radius-md)] bg-accent-soft pl-1.5 pr-3 text-sm font-medium text-accent transition hover:bg-secondary"
            onClick={goBack}
            onKeyDown={(event) => {
              // cmdk would take it for opening the selected row.
              if (event.key === "Enter") event.stopPropagation();
            }}
          >
            <ChevronLeft className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{level.item.label}</span>
          </button>
        ) : null}
        <div className="min-w-0 flex-1">
          <CommandInput
            ref={field}
            placeholder={level ? labels.searchInside : labels.search}
            value={query}
            onValueChange={(text) => {
              letGoOfReturn();
              setQuery(text);
            }}
          />
        </div>
      </div>
      <p
        role="status"
        className={cn(
          total > 0 ? "sr-only" : "px-3 pb-6 pt-8 text-center text-sm text-muted-foreground",
        )}
      >
        {total > 0
          ? `${level ? `${level.item.label}: ` : ""}${labels.resultCount(total)} ${failure}`
          : pending
            ? labels.searching
            : failure || labels.empty}
      </p>
      <CommandList ref={list} label={labels.results} className="max-h-[min(26rem,55vh)]">
        {showsRecent && lately.held > 0 ? (
          <CommandGroup heading={labels.recent}>
            {Array.from({ length: lately.held }, (_, index) => (
              <div key={index} aria-hidden="true" className="flex h-9 items-center px-3">
                <span className="h-3 w-1/2 rounded bg-secondary" />
              </div>
            ))}
          </CommandGroup>
        ) : null}
        {[
          ...groupItems(recentItems, "recent"),
          ...groupItems(matches, level ? `in:${depth}` : "item"),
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
                  aria-keyshortcuts={openInside && item.hasInside ? "Tab" : undefined}
                  onClickCapture={(event) => handleClickCapture(event, item)}
                  onSelect={() => select(item)}
                >
                  {Icon ? (
                    <Icon className="size-4 shrink-0 text-accent" aria-hidden="true" />
                  ) : (
                    <span className="size-4 shrink-0" />
                  )}
                  <span
                    className={
                      item.wraps
                        ? "flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-x-3"
                        : "contents"
                    }
                  >
                    <span
                      className={cn(
                        "min-w-0 font-medium",
                        item.wraps ? "line-clamp-3 break-words" : "truncate",
                      )}
                    >
                      {item.label}
                    </span>{" "}
                    {item.description ? (
                      <span
                        className={cn(
                          "min-w-0 text-xs text-muted-foreground",
                          item.wraps ? "break-words sm:max-w-[60%] sm:shrink-0" : "truncate",
                        )}
                      >
                        {item.description}
                      </span>
                    ) : null}
                  </span>{" "}
                  {item.badge ? <Badge className="shrink-0 py-0.5">{item.badge}</Badge> : null}
                  {item.shortcut ? <Keys className="ml-auto">{item.shortcut}</Keys> : null}
                  {openInside && item.hasInside ? (
                    // What Tab does, for a finger or a mouse.
                    <span
                      aria-hidden="true"
                      title={labels.hints.inside}
                      data-command-inside=""
                      className="-my-1.5 -mr-1.5 ml-auto grid size-8 shrink-0 place-items-center rounded-[var(--radius-md)] text-muted-foreground transition hover:bg-accent-soft hover:text-accent"
                      onClick={(event) => {
                        event.stopPropagation();
                        lookInside(item);
                      }}
                    >
                      <ChevronRight className="size-4" />
                    </span>
                  ) : null}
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
        {canStepIn ? (
          <span>
            <Keys>Tab</Keys> {labels.hints.inside}
          </span>
        ) : null}
        {level ? (
          <span>
            <Keys>⌫</Keys> {labels.hints.back}
          </span>
        ) : null}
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

type Level<T> = {
  item: T;
  /** What was typed when it was opened. */
  outerQuery: string;
  /** `null` until it has loaded. */
  items: readonly T[] | null;
  failed: boolean;
};

/** The items stepped into, the innermost last. The outer lists are kept for the way back. */
function useLevels<T extends CommandPaletteItem>(
  openInside: CommandPaletteProps<T>["openInside"],
  select: (id: string) => void,
) {
  const [levels, setLevels] = useState<readonly Level<T>[]>([]);
  const loading = useRef<AbortController | null>(null);

  useEffect(() => () => loading.current?.abort(), []);

  async function stepIn(item: T, outerQuery: string) {
    if (!openInside) return;

    loading.current?.abort();
    const controller = new AbortController();
    loading.current = controller;
    const opened: Level<T> = { item, outerQuery, items: null, failed: false };
    setLevels((outer) => [...outer, opened]);
    // With none selected, cmdk takes the first row that arrives.
    select("");

    let loaded: Level<T>;
    try {
      loaded = { ...opened, items: await openInside(item, controller.signal) };
    } catch {
      loaded = { ...opened, failed: true };
    }
    // Aborted once it is stepped out of, or the palette closes.
    if (controller.signal.aborted) return;
    setLevels((current) => current.map((level) => (level === opened ? loaded : level)));
  }

  function stepOut() {
    loading.current?.abort();
    setLevels((current) => current.slice(0, -1));
  }

  return { level: levels.at(-1), depth: levels.length, stepIn, stepOut };
}

/** What `recent` loads, once per opening, and how many rows to hold for it until then. */
function useRecentItems<T extends CommandPaletteItem>(
  recent: CommandPaletteProps<T>["recent"],
  onLoad: (firstId: string) => void,
) {
  const [state, setState] = useState<{ items: readonly T[]; held: number }>({
    items: [],
    held: recent?.count ?? 0,
  });
  const load = useEffectEvent((signal: AbortSignal) => recent?.load(signal));
  const announce = useEffectEvent(onLoad);

  useEffect(() => {
    const controller = new AbortController();

    void (async () => {
      let items: readonly T[] = [];
      try {
        items = (await load(controller.signal)) ?? [];
      } catch {
        // The rest of the list does not depend on it.
      }
      if (controller.signal.aborted) return;

      setState({ items, held: 0 });
      if (items[0]) announce(items[0].id);
    })();

    return () => controller.abort();
  }, []);

  return state;
}

function firstEnabled<T extends CommandPaletteItem>(items: readonly T[]) {
  return items.find((item) => !item.disabled);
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
