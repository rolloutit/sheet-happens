import type { LucideIcon } from "lucide-react";

export type CommandPaletteItem = {
  /** Unique across the whole list. */
  id: string;
  label: string;
  group: string;
  /** Tells two items of the same name apart, e.g. an admin page from a member's own. */
  description?: string;
  shortcut?: string;
  /** Synonyms and other-language names. Matched, never shown. */
  keywords?: readonly string[];
  icon?: LucideIcon;
  disabled?: boolean;
  /** Left out of the untyped list, so that stays short. */
  searchOnly?: boolean;
  /** Set when the item is a place rather than a function: it can be opened in a new tab. */
  href?: string;
};

export type CommandPaletteLabels = {
  title: string;
  description: string;
  search: string;
  results: string;
  /** Announced to screen readers after each keystroke. */
  resultCount: (count: number) => string;
  empty: string;
  close: string;
  hints: { move: string; open: string; newTab: string };
};

export type CommandPaletteProps<T extends CommandPaletteItem = CommandPaletteItem> = {
  /** Shown in this order until something is typed, then ranked. */
  items: readonly T[];
  open: boolean;
  labels: CommandPaletteLabels;
  /** How `⌘Enter` is written on this machine. */
  newTabKeys?: string;
  className?: string;
  onOpenChange: (open: boolean) => void;
  /** Called after `onOpenChange(false)`. `newTab` is only ever true for an item with an `href`. */
  onSelect: (item: T, options: { newTab: boolean }) => void;
};
