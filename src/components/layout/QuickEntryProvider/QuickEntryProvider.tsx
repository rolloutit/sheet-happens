"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useTransition } from "react";

import { notify } from "@/src/components/sheet/Toast";

import type {
  QuickEntryActionResult,
  QuickEntryProviderProps,
  SaveQuickEntry,
} from "./QuickEntryProvider.types";

/** Longer than the undo on `/time`: here the entry is saved without a form to look it over in. */
const UNDO_TOAST_MS = 10_000;

const QuickEntryContext = createContext<SaveQuickEntry | null>(null);

/**
 * Lets the palette log time from any page. Mounted in the root layout, like `RunningTimerProvider`:
 * the actions belong to `/time`, which the shell must not import, and the toast has to outlive a
 * navigation.
 */
export function QuickEntryProvider({ saveAction, undoAction, children }: QuickEntryProviderProps) {
  const router = useRouter();
  const t = useTranslations("AppShell.command.quickEntry");
  const [, startTransition] = useTransition();

  const save = useCallback<SaveQuickEntry>(
    (entry, summary) => {
      /** Whether it went through. Everything else is said here. */
      async function run(action: () => Promise<QuickEntryActionResult>) {
        const result = await action().catch(() => null);
        if (result?.status === "success") {
          router.refresh();
          return result;
        }
        notify("error", result?.message ?? t("failed"));
        return null;
      }

      startTransition(async () => {
        const saved = await run(() => saveAction({ ...entry, source: "FORM" }));
        if (!saved) return;

        const { timeEntryId } = saved;
        notify("success", t("saved"), {
          description: summary,
          duration: UNDO_TOAST_MS,
          action: timeEntryId
            ? {
                label: t("undo"),
                onClick: () =>
                  startTransition(async () => {
                    if (await run(() => undoAction({ timeEntryId }))) notify("info", t("undone"));
                  }),
              }
            : undefined,
        });
      });
    },
    [router, saveAction, t, undoAction],
  );

  return <QuickEntryContext.Provider value={save}>{children}</QuickEntryContext.Provider>;
}

/** `null` without a provider, as in stories: then the palette does not offer to log time. */
export function useSaveQuickEntry(): SaveQuickEntry | null {
  return useContext(QuickEntryContext);
}
