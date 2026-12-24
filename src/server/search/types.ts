import type { prisma } from "@/src/server/db/client";

/** In the order the groups appear when two of them match equally well. */
export const SEARCH_RESULT_TYPES = [
  "my-leave",
  "my-payslip",
  "my-timesheet",
  "my-invoice",
  "my-declared-hours",
  "my-time-entry",
  "person",
  "project",
  "project-group",
  "assignment",
  "rate",
  "payslip",
  "timesheet",
  "invoice",
  "leave",
  "allowance",
  "declared-hours",
  "report-export",
  "attendance-export",
  "time-entry",
  "manual-topic",
] as const;

export type SearchResultType = (typeof SEARCH_RESULT_TYPES)[number];

/** A result that can be asked for again. Time entries are grouped by their text and have no id. */
export type SearchRecord = {
  type: Exclude<SearchResultType, "my-time-entry" | "time-entry">;
  id: string;
};

/** What the palette can step into. */
export const OPENABLE_TYPES = ["person", "project"] as const;
export type OpenableRecord = { type: (typeof OPENABLE_TYPES)[number]; id: string };

/** Who is searching. Built from the session by the route, never from the request. */
export type SearchViewer = {
  memberId: string;
  /** Passed the same check as the admin pages, authenticator app included. */
  isAdmin: boolean;
  profile: "EMPLOYEE" | "CONTRACTOR";
};

export type SearchTranslate = (key: string, values?: Record<string, string | number>) => string;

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
  | "leaveAllowance"
  | "monthlyHourDeclaration"
  | "reportExport"
  | "attendanceExport"
  | "timeEntry"
  | "$queryRaw"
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

/** `hint` is set when the match is in one of the document's notes. */
export type RankedDocument = { document: SearchDocument; score: number; hint?: string };

type SearchProviderBase = {
  type: SearchResultType;
  isAvailable: (viewer: SearchViewer) => boolean;
  /** A list page, filtered as far as it can be, that holds all of these; `null` when none does. */
  moreHref?: (matches: readonly SearchDocument[], query: string) => string | null;
  /** Listed below everything else, however well it matches. */
  last?: boolean;
};

/** A short list, read whole and matched by `rankDocuments`. */
export type ListSearchProvider = SearchProviderBase & {
  /** `query` is for what only the database can match: the content of a file (`findInFiles`). */
  load: (context: SearchContext & { query: string }, db: SearchDb) => Promise<SearchDocument[]>;
};

/** A table that only grows, matched and ranked in the database. */
export type QuerySearchProvider = SearchProviderBase & {
  find: (
    context: SearchContext & { query: string; limit: number },
    db: SearchDb,
  ) => Promise<{ total: number; ranked: RankedDocument[] }>;
};

export type SearchProvider = ListSearchProvider | QuerySearchProvider;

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

/** A result asked for by its id, so the row has to say what it is. */
export type FoundRecord = SearchResultItem & { type: SearchRecord["type"] };

/** The pages that show one person or one project. */
export type InsideLink = {
  kind: "overview" | "edit" | "details" | "rates" | "payslips" | "timesheets" | "leave" | "report";
  href: string;
};

export type InsideRecord = { links: InsideLink[]; groups: SearchResultGroup[] };

/** What saving a typed line needs. The save checks all of it again. */
export type QuickEntryPayload = {
  projectId: string;
  description: string;
  durationMinutes: number;
  localDate: string;
};

/** One reading of a typed line as a time entry; without `entry`, why there is none. */
export type QuickEntryRow = { title: string; subtitle?: string; entry: QuickEntryPayload | null };
