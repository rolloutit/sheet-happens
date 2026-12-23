import type { CommandPaletteItem } from "../CommandPalette";

/** A command of the open page. One that shares an id with a shell command replaces it. */
export type PageCommand = CommandPaletteItem & { run: () => void };

export type CommandRegistryValue = {
  set: (owner: string, commands: readonly PageCommand[]) => void;
  remove: (owner: string) => void;
  /** Everything registered right now. */
  list: () => PageCommand[];
};
