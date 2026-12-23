import { toSearchWords } from "@/src/lib/search-match";
import type { DocumentType } from "@/src/server/db/generated/enums";

import { maskIdentifiers } from "./mask";

/** The files whose content is searched. A report or an attendance record repeats what is in the app. */
export const INDEXED_TYPES = [
  "PAYSLIP",
  "CONTRACTOR_INVOICE",
  "HOURS_PROOF",
  "SICK_NOTE",
] as const satisfies readonly DocumentType[];

export type IndexedType = (typeof INDEXED_TYPES)[number];

/** Whose files name them by numbers that nobody may search for. */
const MASKED_TYPES: readonly IndexedType[] = ["PAYSLIP", "SICK_NOTE"];

/** Longer than any word: an encoded blob or a line of underscores. */
const MAX_WORD_LENGTH = 60;

/**
 * What is stored of a file: its distinct words, folded, in alphabetical order, each between spaces.
 * Enough for a search that matches word by word in any order, and not a readable copy of the file.
 */
export function toFileWords(text: string, type: IndexedType): string {
  // NFKC turns the ligatures and wide digits PDFs like into plain letters; a soft hyphen is invisible.
  const plain = text.normalize("NFKC").replaceAll("\u00AD", "");
  const words = toSearchWords(MASKED_TYPES.includes(type) ? maskIdentifiers(plain) : plain);
  const distinct = [...new Set(words)].filter((word) => word.length <= MAX_WORD_LENGTH).sort();

  return distinct.length > 0 ? ` ${distinct.join(" ")} ` : "";
}
