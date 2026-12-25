import { foldForSearch } from "@/src/lib/text-search";

/** What two names of a cost type are compared by: case, accents and spacing do not make a new one. */
export function nameKey(name: string) {
  return foldForSearch(name).folded.replace(/\s+/g, " ").trim();
}

/** A person's name, whichever of its parts comes first. */
function personKey(name: string) {
  return nameKey(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .sort()
    .join(" ");
}

/**
 * Whether two names have a word in common, like `Atlas` and `Atlas - Places`. Too careful on purpose:
 * it decides what is not created without asking.
 */
export function resembles(left: string, right: string) {
  const wordsOf = (name: string) =>
    nameKey(name)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2);
  const words = new Set(wordsOf(left));
  const joined = [left, right].map((name) => nameKey(name).replace(/[^\p{L}\p{N}]+/gu, ""));
  return joined[0] === joined[1] || wordsOf(right).some((word) => words.has(word));
}

/** The one option with the same name. With two of them there is nothing to suggest. */
export function suggestByName<T extends { name: string }>(
  name: string,
  options: readonly T[],
  kind: "project" | "person",
): T | null {
  const keyOf = kind === "person" ? personKey : nameKey;
  const key = keyOf(name);
  const matches = key ? options.filter((option) => keyOf(option.name) === key) : [];
  return matches.length === 1 ? matches[0]! : null;
}
