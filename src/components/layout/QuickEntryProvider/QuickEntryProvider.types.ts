import type { ReactNode } from "react";

import type { QuickEntryPayload } from "@/src/server/search";

export type QuickEntryActionResult = {
  status: "idle" | "success" | "error";
  message: string;
  timeEntryId?: string;
};

/** Saves the entry and says so, with a way to take it back. `summary` is what the row showed. */
export type SaveQuickEntry = (entry: QuickEntryPayload, summary: string) => void;

export type QuickEntryProviderProps = {
  saveAction: (entry: QuickEntryPayload & { source: "FORM" }) => Promise<QuickEntryActionResult>;
  undoAction: (input: { timeEntryId: string }) => Promise<QuickEntryActionResult>;
  children: ReactNode;
};
