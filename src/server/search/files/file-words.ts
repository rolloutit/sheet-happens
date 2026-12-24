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
 *
 * `pictureText` is what was read from the pictures in it. An identifier is recognized by its check
 * digit, which no longer fits when one digit was misread, so no number from a picture is kept of the
 * files that have to be masked. Nor any number of a sick note: a scanner may have read it before us.
 */
export function toFileWords(text: string, type: IndexedType, pictureText = ""): string {
  const isMasked = MASKED_TYPES.includes(type);
  const written = toSearchWords(isMasked ? maskIdentifiers(toPlain(text)) : toPlain(text));
  const seen = toSearchWords(toPlain(pictureText));
  const words = [
    ...(type === "SICK_NOTE" ? withoutNumbers(written) : written),
    ...(isMasked ? withoutNumbers(seen) : seen),
  ];
  const distinct = [...new Set(words)].filter((word) => word.length <= MAX_WORD_LENGTH).sort();

  return distinct.length > 0 ? ` ${distinct.join(" ")} ` : "";
}

/** NFKC turns the ligatures and wide digits PDFs like into plain letters; a soft hyphen is invisible. */
const toPlain = (text: string) => text.normalize("NFKC").replaceAll("\u00AD", "");

/** Leaves out `7gg` as well: that is what became of a `788`. */
const withoutNumbers = (words: readonly string[]) => words.filter((word) => !/\p{N}/u.test(word));
