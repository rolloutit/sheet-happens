import type { SearchRecord } from "@/src/server/search";

const KEY_PREFIX = "sheet-happens:recent:";
/** How many the palette shows. */
export const RECENT_SHOWN = 5;
/** A few more are kept, for when some can no longer be opened. The server takes no more either. */
const RECENT_KEPT = 10;

/*
 * What the member opened from the palette, newest first: a type and an id, never a name. The server
 * turns them into rows on every opening. Storage may be blocked or full; then nothing is remembered.
 */

export function readRecent(memberId: string | undefined): SearchRecord[] {
  if (!memberId) return [];

  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY_PREFIX + memberId) ?? "[]");
    return Array.isArray(stored) ? stored.filter(isRecord).slice(0, RECENT_KEPT) : [];
  } catch {
    return [];
  }
}

export function rememberRecent(memberId: string | undefined, { type, id }: SearchRecord) {
  if (!memberId) return;

  const others = readRecent(memberId).filter((record) => record.type !== type || record.id !== id);
  try {
    localStorage.setItem(
      KEY_PREFIX + memberId,
      JSON.stringify([{ type, id }, ...others].slice(0, RECENT_KEPT)),
    );
  } catch {
    // See above.
  }
}

/** On sign-out, for everyone who used this browser. */
export function clearRecent() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(KEY_PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // See above.
  }
}

function isRecord(value: unknown): value is SearchRecord {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    "id" in value &&
    typeof value.id === "string"
  );
}
