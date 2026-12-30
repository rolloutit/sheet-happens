import type { CommandPaletteItem } from "../CommandPalette";

/** A command of the open page. One that shares an id with a shell command replaces it. */
export type PageCommand = CommandPaletteItem & { run: () => void };

/** What the open page does itself for a command of the shell, which stays listed as it is. */
export type CommandOverride = { id: string; run: () => void; label?: undefined };

export type RegisteredCommand = PageCommand | CommandOverride;

export type CommandRegistryValue = {
  set: (owner: string, commands: readonly RegisteredCommand[]) => void;
  remove: (owner: string) => void;
  /** Everything registered right now. */
  list: () => RegisteredCommand[];
};
