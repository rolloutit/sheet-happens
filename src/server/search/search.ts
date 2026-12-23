import { toSearchWords } from "@/src/lib/search-match";
import { prisma } from "@/src/server/db/client";

import { rankDocuments } from "./rank";
import { searchProviders } from "./registry";
import type {
  SearchContext,
  SearchDb,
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
 * The lists are short, so they are read live and matched here by the rules the commands are matched
 * by in the browser. What a viewer may find is decided by the providers, from the session's member.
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
      const ranked = rankDocuments(await provider.load(context, db), query);
      const matches = ranked.map(({ document }) => document);

      return {
        best: Math.max(0, ...ranked.map(({ score }) => score)),
        group: {
          type: provider.type,
          total: ranked.length,
          items: ranked.slice(0, SEARCH_GROUP_SIZE).map(({ document, hint }): SearchResultItem => ({
            id: document.id,
            title: document.title,
            subtitle: document.subtitle,
            badge: document.badge,
            href: document.href,
            hint,
          })),
          moreHref:
            ranked.length > SEARCH_GROUP_SIZE
              ? (provider.moreHref?.(matches, query) ?? null)
              : null,
        } satisfies SearchResultGroup,
      };
    }),
  );

  return groups
    .filter(({ group }) => group.total > 0)
    .sort((a, b) => b.best - a.best)
    .map(({ group }) => group);
}
