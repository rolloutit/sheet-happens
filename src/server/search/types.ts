import type { prisma } from "@/src/server/db/client";

/** In the order the groups appear when two of them match equally well. */
export const SEARCH_RESULT_TYPES = [
  "my-leave",
  "my-payslip",
  "my-timesheet",
  "my-invoice",
  "person",
  "project",
  "project-group",
  "assignment",
  "rate",
  "payslip",
  "timesheet",
  "invoice",
  "leave",
] as const;

export type SearchResultType = (typeof SEARCH_RESULT_TYPES)[number];

/** Who is searching. Built from the session by the route, never from the request. */
export type SearchViewer = {
  memberId: string;
  /** Passed the same check as the admin pages, authenticator app included. */
  isAdmin: boolean;
  profile: "EMPLOYEE" | "CONTRACTOR";
};

export type SearchTranslate = (key: string) => string;

export type SearchContext = {
  viewer: SearchViewer;
  locale: string;
  /** Translator without a namespace, so a status is called what its own page calls it. */
  t: SearchTranslate;
};

/** The models the providers read. */
export type SearchDb = Pick<
  typeof prisma,
  | "member"
  | "project"
  | "projectGroup"
  | "projectAssignment"
  | "payslip"
  | "timesheet"
  | "contractorInvoice"
  | "leave"
>;

export type SearchDocument = {
  id: string;
  title: string;
  subtitle?: string;
  /** Shown as a small label, e.g. "archived". */
  badge?: string;
  href: string;
  /** Matched, never shown: other-language names, month and status words, slugs. */
  words?: readonly string[];
  /**
   * Free text that somebody wrote. A row found only here says so with `hint`, and never quotes it:
   * the palette is what gets opened while a screen is being shared.
   */
  notes?: readonly { text: string | null | undefined; hint: string }[];
  /** Inactive or archived: listed after everything that is not. */
  dormant?: boolean;
  /** `YYYY-MM-DD`; the newer of two equal matches comes first. */
  date?: string;
  /** What the admin list can be narrowed to, for `moreHref`. */
  memberId?: string;
  month?: string;
};

export type SearchProvider = {
  type: SearchResultType;
  isAvailable: (viewer: SearchViewer) => boolean;
  load: (context: SearchContext, db: SearchDb) => Promise<SearchDocument[]>;
  /** A list page, filtered as far as it can be, that holds all of these; `null` when none does. */
  moreHref?: (matches: readonly SearchDocument[], query: string) => string | null;
};

/** What travels to the browser: nothing that is not on the row. */
export type SearchResultItem = Pick<
  SearchDocument,
  "id" | "title" | "subtitle" | "badge" | "href"
> & {
  /** Set when the match is in somebody's text rather than on the row. */
  hint?: string;
};

export type SearchResultGroup = {
  type: SearchResultType;
  total: number;
  items: SearchResultItem[];
  moreHref: string | null;
};
