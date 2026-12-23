import { toSearchWords } from "@/src/lib/search-match";
import { prisma } from "@/src/server/db/client";

import { rankDocuments } from "./rank";
import { searchProviders } from "./registry";
import type {
  RankedDocument,
  SearchContext,
  SearchDb,
  SearchDocument,
  SearchProvider,
  SearchResultGroup,
  SearchResultItem,
} from "./types";

export const SEARCH_GROUP_SIZE = 5;
/** One letter matches nearly everything and says nothing. */
export const SEARCH_MIN_LENGTH = 2;

/**
 * The data half of the `⌘K` palette (`docs/universal-search.md`).
 *
 * Short lists are read live and matched here by the rules the commands are matched by in the browser;
 * time entries and the content of files are matched by the same rules in the database. What a viewer
 * may find is decided by the providers, from the session's member.
 */
export async function searchData(
  { query, ...context }: SearchContext & { query: string },
  deps: { db?: SearchDb; providers?: readonly SearchProvider[] } = {},
): Promise<SearchResultGroup[]> {
  if (toSearchWords(query).join("").length < SEARCH_MIN_LENGTH) return [];

  const db = deps.db ?? prisma;
  const available = (deps.providers ?? searchProviders).filter((provider) =>
    provider.isAvailable(context.viewer),
  );
  const groups = await Promise.all(
    available.map(async (provider) => {
      const { total, ranked } = await findMatches(provider, { ...context, query }, db);
      const matches = ranked.map(({ document }) => document);

      return {
        last: provider.last ?? false,
        best: Math.max(0, ...ranked.map(({ score }) => score)),
        group: {
          type: provider.type,
          total,
          items: ranked
            .slice(0, SEARCH_GROUP_SIZE)
            .map(({ document, hint }) => toResultItem(document, hint)),
          moreHref:
            total > SEARCH_GROUP_SIZE ? (provider.moreHref?.(matches, query) ?? null) : null,
        } satisfies SearchResultGroup,
      };
    }),
  );

  return groups
    .filter(({ group }) => group.total > 0)
    .sort((a, b) => Number(a.last) - Number(b.last) || b.best - a.best)
    .map(({ group }) => group);
}

/** Leaves behind what only matching needs: words, notes and other people's ids. */
export function toResultItem(document: SearchDocument, hint?: string): SearchResultItem {
  const { id, title, subtitle, badge, href } = document;
  return { id, title, subtitle, badge, href, hint };
}

async function findMatches(
  provider: SearchProvider,
  { query, ...context }: SearchContext & { query: string },
  db: SearchDb,
): Promise<{ total: number; ranked: RankedDocument[] }> {
  if ("find" in provider) return provider.find({ ...context, query, limit: SEARCH_GROUP_SIZE }, db);

  const ranked = rankDocuments(await provider.load({ ...context, query }, db), query);
  return { total: ranked.length, ranked };
}
