"use client";

import { createContext, useContext } from "react";

import type { ShellAttention, ShellAttentionProviderProps } from "./ShellAttentionProvider.types";

const ShellAttentionContext = createContext<ShellAttention>({ people: false });

/** Carries the navigation badges from the root layout to the shell every page renders itself. */
export function ShellAttentionProvider({ attention, children }: ShellAttentionProviderProps) {
  return (
    <ShellAttentionContext.Provider value={attention}>{children}</ShellAttentionContext.Provider>
  );
}

/** No badge without a provider, as in the shell's tests and stories. */
export function useShellAttention() {
  return useContext(ShellAttentionContext);
}
