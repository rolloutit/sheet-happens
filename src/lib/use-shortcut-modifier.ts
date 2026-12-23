"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

function isApplePlatform() {
  return /mac|iphone|ipad|ipod/i.test(navigator.platform);
}

/**
 * How this machine writes and presses the main shortcut modifier.
 *
 * The server cannot know the platform, so it renders the Mac form and the browser corrects it on
 * hydration; `useSyncExternalStore` is what makes that a correction and not a mismatch.
 */
export function useShortcutModifier() {
  const apple = useSyncExternalStore(subscribe, isApplePlatform, () => true);

  return {
    /** Prefix for a key hint: `⌘K` or `Ctrl K`. */
    hint: (key: string) => (apple ? `⌘${key}` : `Ctrl ${key}`),
    /** Exactly the modifier: Ctrl+K edits text on a Mac, and Ctrl+Shift+K belongs to the browser. */
    matches: (event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">) =>
      !event.altKey &&
      !event.shiftKey &&
      (apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey),
  };
}
