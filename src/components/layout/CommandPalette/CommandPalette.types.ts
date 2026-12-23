import type { LucideIcon } from "lucide-react";

export type CommandPaletteItem = {
  /** Unique across the whole list. */
  id: string;
  label: string;
  group: string;
  /** Tells two items of the same name apart, e.g. an admin page from a member's own. */
  description?: string;
  /** A state worth seeing before opening it, e.g. "archived". */
  badge?: string;
  /** Text that has to be read before `Enter`: more lines on a phone instead of a cut end. */
  wraps?: boolean;
  shortcut?: string;
  /** Synonyms and other-language names. Matched, never shown. */
  keywords?: readonly string[];
  icon?: LucideIcon;
  disabled?: boolean;
  /** Left out of the untyped list, so that stays short. */
  searchOnly?: boolean;
  /** Set when the item is a place rather than a function: it can be opened in a new tab. */
  href?: string;
  /** Has more behind it: `Tab` lists that with `openInside`. */
  hasInside?: boolean;
  /** A way onward rather than a match, e.g. "Open all in the list". Not counted as a result. */
  onward?: boolean;
};

export type CommandPaletteLabels = {
  title: string;
  description: string;
  search: string;
  results: string;
  /** Announced to screen readers after each keystroke. */
  resultCount: (count: number) => string;
  empty: string;
  /** While `search` is on its way, and when it failed. */
  searching: string;
  failed: string;
  close: string;
  /** Heading of the `recent` rows. */
  recent: string;
  /** Inside an item: the field's placeholder, the way back out, and a list that did not load. */
  searchInside: string;
  back: (name: string) => string;
  insideFailed: string;
  hints: { move: string; open: string; newTab: string; inside: string; back: string };
};

export type CommandPaletteProps<T extends CommandPaletteItem = CommandPaletteItem> = {
  /** Shown in this order until something is typed, then ranked. */
  items: readonly T[];
  /**
   * Finds more for the typed text, elsewhere than in `items`. Its rows are shown as they come, below
   * the matching items, so nothing already on screen moves. Must reject when it fails; `signal`
   * aborts as soon as the text changes or the palette closes.
   */
  search?: (query: string, signal: AbortSignal) => Promise<readonly T[]>;
  /**
   * What was opened lately, on top of the untyped list. Loaded on every opening; `count` rows are held
   * for it until then, so the list does not jump. Left out without a word when it fails.
   */
  recent?: { count: number; load: (signal: AbortSignal) => Promise<readonly T[]> };
  /** Lists what belongs to an item with `hasInside`. Typing filters that list. Rejects on failure. */
  openInside?: (item: T, signal: AbortSignal) => Promise<readonly T[]>;
  open: boolean;
  labels: CommandPaletteLabels;
  /** How `⌘Enter` is written on this machine. */
  newTabKeys?: string;
  className?: string;
  onOpenChange: (open: boolean) => void;
  /** Called after `onOpenChange(false)`. `newTab` is only ever true for an item with an `href`. */
  onSelect: (item: T, options: { newTab: boolean }) => void;
};
