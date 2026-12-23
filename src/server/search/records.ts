import { prisma } from "@/src/server/db/client";

import { searchProviders } from "./registry";
import { SEARCH_GROUP_SIZE, toResultItem } from "./search";
import type { FoundRecord, SearchContext, SearchDb, SearchRecord } from "./types";

/** How many ids one request may ask for. More than are shown, since some may be gone by now. */
export const MAX_RECORDS = 10;

/**
 * The rows of records that were found before, in the order asked: the palette's recent items.
 *
 * The browser remembers no more than a type and an id. Each is looked up among what its provider
 * gives this viewer, so an id of somebody else's record, or of one that is gone, finds nothing.
 */
export async function findRecords(
  { records, ...context }: SearchContext & { records: readonly SearchRecord[] },
  db: SearchDb = prisma,
): Promise<FoundRecord[]> {
  const types = [...new Set(records.map(({ type }) => type))];
  const found = new Map(
    await Promise.all(
      types.map(async (type) => [type, await loadRecords(type, context, db)] as const),
    ),
  );

  return records
    .flatMap(({ type, id }) => {
      const document = found.get(type)?.find((candidate) => candidate.id === id);
      return document ? { type, ...toResultItem(document) } : [];
    })
    .slice(0, SEARCH_GROUP_SIZE);
}

/** Everything of one type the viewer could find; nothing when the type is not theirs to search. */
export async function loadRecords(
  type: SearchRecord["type"],
  context: SearchContext,
  db: SearchDb,
) {
  const provider = searchProviders.find((candidate) => candidate.type === type);
  if (!provider?.isAvailable(context.viewer) || !("load" in provider)) return [];
  return provider.load({ ...context, query: "" }, db);
}
