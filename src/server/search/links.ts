import type { SearchDocument } from "./types";

/** A path with its search params; `undefined` leaves one out. */
export function withParams(path: string, params: Record<string, string | undefined>) {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value) search.set(name, value);
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

/**
 * The person and the month every match has in common.
 *
 * The admin lists filter by these, while their text search takes a phrase literally: "lena december"
 * or a missing accent would open an empty list there. `null` when the matches share neither.
 */
export function sharedFilter(matches: readonly SearchDocument[]) {
  const member = shared(matches.map(({ memberId }) => memberId));
  const month = shared(matches.map((match) => match.month));
  return member || month ? { member, month } : null;
}

/** Whether a list's plain text filter would find every one of these too. */
export function listFinds(
  matches: readonly SearchDocument[],
  query: string,
  text: (match: SearchDocument) => string,
) {
  const needle = query.trim().toLowerCase();
  return matches.every((match) => !match.dormant && text(match).toLowerCase().includes(needle));
}

function shared(values: (string | undefined)[]) {
  return values.every((value) => value === values[0]) ? values[0] : undefined;
}
