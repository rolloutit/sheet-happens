"use client";

import { createContext, useContext, useEffect, useId, type ReactNode } from "react";

import type { CommandRegistryValue, RegisteredCommand } from "./CommandRegistry.types";

const CommandRegistryContext = createContext<CommandRegistryValue | null>(null);

/**
 * Where the open page leaves its commands for the shell's palette.
 *
 * Pages are Server Components and cannot hand the shell a callback, so a page's client component
 * registers instead. A plain store rather than state: the palette reads it once, on opening, so a
 * page may register on every render without re-rendering the shell around it.
 */
export function createCommandRegistry(): CommandRegistryValue {
  const owners = new Map<string, readonly RegisteredCommand[]>();

  return {
    set: (owner, commands) => void owners.set(owner, commands),
    remove: (owner) => void owners.delete(owner),
    list: () => [...owners.values()].flat(),
  };
}

export function CommandRegistryProvider({
  registry,
  children,
}: {
  registry: CommandRegistryValue;
  children: ReactNode;
}) {
  return <CommandRegistryContext value={registry}>{children}</CommandRegistryContext>;
}

/**
 * Offers this page's commands in `⌘K` for as long as the caller is mounted. Does nothing outside an
 * `AppShell`, so a page component can still be rendered alone in a test.
 */
export function useRegisterCommands(commands: readonly RegisteredCommand[]) {
  const registry = useContext(CommandRegistryContext);
  const owner = useId();

  // On every commit, so the handlers never go stale.
  useEffect(() => {
    registry?.set(owner, commands);
  });
  useEffect(() => () => registry?.remove(owner), [owner, registry]);
}
