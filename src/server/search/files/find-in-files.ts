import { toSearchWords, withoutEnding } from "@/src/lib/search-match";
import { Prisma } from "@/src/server/db/generated/client";

import type { SearchContext, SearchDb, SearchDocument } from "../types";
import type { IndexedType } from "./file-words";

const databaseType: Record<IndexedType, string> = {
  PAYSLIP: "payslip",
  CONTRACTOR_INVOICE: "contractor_invoice",
  HOURS_PROOF: "hours_proof",
  SICK_NOTE: "sick_note",
};

/** A note for a row whose file holds some of what was typed. */
export type FileNote = (
  documentId: string | null | undefined,
) => NonNullable<SearchDocument["notes"]>[number];

/**
 * Which of the typed words each file of a kind holds, as a note for its row. `rankDocuments` puts
 * them together with the row's own words, so "lena parking" finds Lena's invoice with a parking fee.
 *
 * The text itself never leaves the database: what comes back is the reader's own query. `whose` is
 * the boundary. A member's id binds the query to the files they own; only an admin's providers may
 * ask for `"everyone"`. The provider's own query is bound the same way, so a file has to pass both.
 */
export async function findInFiles(
  db: SearchDb,
  { query, t }: Pick<SearchContext, "t"> & { query: string },
  { type, whose }: { type: IndexedType; whose: { memberId: string } | "everyone" },
): Promise<FileNote> {
  const typed = [...new Set(toSearchWords(query))];
  // The rules of `matchKeyword`: the start of a known word, or a known word plus a short ending. A
  // word is letters and digits only, so nothing in it means anything to LIKE.
  const patterns = typed.flatMap((word) => [
    { known: word, pattern: `% ${word}%` },
    ...withoutEnding(word).map((stem) => ({ known: stem, pattern: `% ${stem} %` })),
  ]);
  const hint = t("AppShell.command.found.file");
  if (patterns.length === 0) return () => ({ text: null, hint });

  const owned =
    whose === "everyone"
      ? Prisma.empty
      : Prisma.sql`AND document.owner_member_id = ${whose.memberId}::uuid`;
  const rows = await db.$queryRaw<{ document_id: string; known: string[] }[]>`
    SELECT document_text.document_id, array_agg(DISTINCT typed.known) AS known
    FROM (VALUES ${Prisma.join(
      patterns.map(({ known, pattern }) => Prisma.sql`(${known}::text, ${pattern}::text)`),
    )}) AS typed (known, pattern)
    JOIN document_texts document_text ON document_text.words LIKE typed.pattern
    JOIN documents document ON document.id = document_text.document_id
    JOIN members owner ON owner.id = document.owner_member_id
    WHERE document_text.status = 'ready'
      AND document.type = ${databaseType[type]}::document_type
      AND document.status = 'available' AND document.deleted_at IS NULL
      AND owner.anonymized_at IS NULL ${owned}
    GROUP BY document_text.document_id`;

  const found = new Map(rows.map(({ document_id, known }) => [document_id, known.join(" ")]));
  return (documentId) => ({ text: documentId ? found.get(documentId) : null, hint });
}
