import { foldForSearch } from "./text-search";

/**
 * Matching and ranking for the `⌘K` palette (`docs/universal-search.md` §2).
 *
 * Every typed word has to match something the item is known by, in any order, ignoring case and
 * accents. Pure and free of browser APIs, so data search on the server ranks by the same rules as
 * the commands in the browser. Time entries are matched in SQL by the same rules and numbers
 * (`src/server/search/time-entries.ts`): a change here belongs there too.
 */
export type SearchableItem = {
  /** What the row shows. A hit here outranks one in the keywords. */
  label: string;
  /** A second line on the row. Searched like a keyword. */
  description?: string;
  /** Synonyms and other-language names, never shown. Phrases are fine: they are split into words. */
  keywords?: readonly string[];
};

export const SCORE = {
  labelStart: 1,
  labelWord: 0.8,
  keyword: 0.6,
  labelEnding: 0.55,
  keywordEnding: 0.5,
  labelInside: 0.4,
} as const;
/** On top of the average, so an exact name always beats a longer one that starts the same. */
export const EXACT_LABEL_BONUS = 1;

/** Below this a hit in the middle of a word is a coincidence rather than a compound's second half. */
export const MIN_INSIDE_LENGTH = 3;
/** A known word this long may be followed by up to `MAX_ENDING_LENGTH` letters of Hungarian ending. */
const MIN_STEM_LENGTH = 4;
const MAX_ENDING_LENGTH = 3;

/** The words of a text, folded. Punctuation separates words and never has to be typed. */
export function toSearchWords(text: string): string[] {
  return foldForSearch(text)
    .folded.split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** 0 when any typed word matches nothing, otherwise higher is better. */
export function scoreMatch(item: SearchableItem, query: string): number {
  const typed = toSearchWords(query);
  if (typed.length === 0) return 0;

  const label = toSearchWords(item.label);
  const keywords = [...(item.keywords ?? []), item.description ?? ""].flatMap(toSearchWords);
  let total = 0;

  for (const word of typed) {
    const score = scoreWord(word, label, keywords);
    if (score === 0) return 0;
    total += score;
  }

  const exact = typed.join(" ") === label.join(" ") ? EXACT_LABEL_BONUS : 0;
  return total / typed.length + exact;
}

/** The items that match, best first. Equal scores keep the order they came in. */
export function rankMatches<T extends SearchableItem>(items: readonly T[], query: string): T[] {
  return items
    .map((item) => ({ item, score: scoreMatch(item, query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}

function scoreWord(word: string, label: readonly string[], keywords: readonly string[]): number {
  if (label[0]?.startsWith(word)) return SCORE.labelStart;
  if (label.some((known) => known.startsWith(word))) return SCORE.labelWord;
  const keyword = matchKeyword(word, keywords);
  if (keyword === "start") return SCORE.keyword;
  if (label.some((known) => hasEnding(word, known))) return SCORE.labelEnding;
  if (keyword === "ending") return SCORE.keywordEnding;
  if (word.length >= MIN_INSIDE_LENGTH && label.some((known) => known.includes(word))) {
    return SCORE.labelInside;
  }
  return 0;
}

/** How a folded word matches among other folded words, if it does. */
export function matchKeyword(word: string, known: readonly string[]): "start" | "ending" | null {
  if (known.some((candidate) => candidate.startsWith(word))) return "start";
  return known.some((candidate) => hasEnding(word, candidate)) ? "ending" : null;
}

/** The words that `word` would be with a short ending: `projektet` gives `projekte`, `projekt`… */
export function withoutEnding(word: string): string[] {
  return Array.from({ length: MAX_ENDING_LENGTH }, (_, index) => word.slice(0, -1 - index)).filter(
    (stem) => stem.length >= MIN_STEM_LENGTH,
  );
}

/** `projektet` against `projekt`: the known word plus a short ending. */
function hasEnding(word: string, known: string): boolean {
  return (
    known.length >= MIN_STEM_LENGTH &&
    word.length - known.length <= MAX_ENDING_LENGTH &&
    word.startsWith(known)
  );
}
