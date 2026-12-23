import { scoreMatch } from "@/src/lib/search-match";

import type { SearchDocument } from "./types";

/** A hit in a note is worth less than any hit on the row itself. */
const NOTE_WEIGHT = 0.3;

export type RankedDocument = { document: SearchDocument; score: number; hint?: string };

/** The documents that match, best first: live before dormant, then by score, then the newest. */
export function rankDocuments(
  documents: readonly SearchDocument[],
  query: string,
): RankedDocument[] {
  return documents
    .flatMap((document) => scoreDocument(document, query) ?? [])
    .sort(
      (a, b) =>
        Number(a.document.dormant ?? false) - Number(b.document.dormant ?? false) ||
        b.score - a.score ||
        (b.document.date ?? "").localeCompare(a.document.date ?? "") ||
        a.document.title.localeCompare(b.document.title),
    );
}

function scoreDocument(document: SearchDocument, query: string): RankedDocument | null {
  const known = {
    label: document.title,
    description: document.subtitle,
    keywords: document.words ?? [],
  };
  const score = scoreMatch(known, query);
  if (score > 0) return { document, score };

  for (const { text, hint } of document.notes ?? []) {
    if (!text) continue;
    // Together with the row's own words, so "lena wedding" finds the note on Lena's leave.
    const noteScore = scoreMatch({ ...known, keywords: [...known.keywords, text] }, query);
    if (noteScore > 0) return { document, score: noteScore * NOTE_WEIGHT, hint };
  }

  return null;
}
