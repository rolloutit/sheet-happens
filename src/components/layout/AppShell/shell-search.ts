import {
  BadgeDollarSign,
  BookOpen,
  CalendarCheck,
  CalendarDays,
  ChartColumn,
  ClipboardCheck,
  Clock,
  FileText,
  Folder,
  FolderKanban,
  History,
  IdCard,
  Info,
  List,
  Pencil,
  Plus,
  ReceiptText,
  Send,
  User,
  UserCheck,
  type LucideIcon,
} from "lucide-react";

import type {
  FoundRecord,
  InsideLink,
  InsideRecord,
  QuickEntryPayload,
  QuickEntryRow,
  SearchRecord,
  SearchResultGroup,
  SearchResultItem,
  SearchResultType,
} from "@/src/server/search";
import type { CommandPaletteItem } from "../CommandPalette";

export type FoundItem = CommandPaletteItem & {
  href: string;
  action?: undefined;
  /** What to remember when it is opened. */
  record?: SearchRecord;
};

/** A typed line that Enter logs. */
export type QuickEntryItem = CommandPaletteItem & {
  entry: QuickEntryPayload | null;
  action?: undefined;
  href?: undefined;
};

type Translate = (key: string, values?: Record<string, string | number>) => string;

const icons: Record<SearchResultType, LucideIcon> = {
  "my-leave": CalendarDays,
  "my-payslip": ReceiptText,
  "my-timesheet": ClipboardCheck,
  "my-invoice": FileText,
  "my-declared-hours": CalendarCheck,
  "my-time-entry": Clock,
  person: User,
  project: FolderKanban,
  "project-group": Folder,
  assignment: UserCheck,
  rate: BadgeDollarSign,
  payslip: ReceiptText,
  timesheet: ClipboardCheck,
  invoice: FileText,
  leave: CalendarDays,
  allowance: CalendarDays,
  "declared-hours": CalendarCheck,
  "report-export": ChartColumn,
  "attendance-export": Send,
  "time-entry": Clock,
  "manual-topic": BookOpen,
};

const insideIcons: Record<InsideLink["kind"], LucideIcon> = {
  overview: IdCard,
  edit: Pencil,
  details: IdCard,
  rates: BadgeDollarSign,
  payslips: ReceiptText,
  timesheets: ClipboardCheck,
  leave: CalendarDays,
  report: ChartColumn,
};

/** A single letter matches nearly everything; the server refuses it too. */
const MIN_QUERY_LENGTH = 2;
/** What the server accepts: a line to log may carry a whole description. */
const MAX_QUERY_LENGTH = 1200;

/**
 * The palette's data search. The server decides from the session what may be found; `isAdmin` only
 * adds the way to the audit log, which is searched on its own page.
 */
export async function searchShellData({
  query,
  signal,
  isAdmin,
  canLog,
  t,
}: {
  query: string;
  signal: AbortSignal;
  isAdmin: boolean;
  canLog: boolean;
  t: Translate;
}): Promise<(FoundItem | QuickEntryItem)[]> {
  if (query.length < MIN_QUERY_LENGTH) return [];

  const { groups, entries = [] } = await post<{
    groups: SearchResultGroup[];
    entries?: QuickEntryRow[];
  }>({ query: query.slice(0, MAX_QUERY_LENGTH) }, signal);
  const toLog = canLog ? entries.map((row, index) => toQuickEntry(row, index, t)) : [];
  const items: (FoundItem | QuickEntryItem)[] = [
    ...toLog,
    ...groups.flatMap((group) => toItems(group, t)),
  ];

  // Below a line that cannot be saved yet it would be the row that Enter takes.
  if (isAdmin && toLog.length === 0) {
    items.push({
      id: "data:audit-log",
      label: t("command.auditLog", { query }),
      group: t("command.auditLogGroup"),
      icon: History,
      href: `/admin/audit?${new URLSearchParams({ q: query })}`,
      onward: true,
    });
  }

  return items;
}

/** The rows of what was opened before. The server leaves out what is no longer the viewer's to see. */
export async function loadRecentItems(
  records: readonly SearchRecord[],
  t: Translate,
  signal: AbortSignal,
): Promise<FoundItem[]> {
  const found = await post<{ records: FoundRecord[] }>({ records }, signal);
  const group = t("command.recent");

  return found.records.map((record) => {
    const item = toItem(record.type, record, group);
    // Of every kind together, so each says which it is.
    const kind = t(`command.dataGroups.${record.type}`);
    return { ...item, description: [kind, item.description].filter(Boolean).join(" · ") };
  });
}

/** What belongs to a person or a project: the pages about them, then who works on what. */
export async function loadInside(
  item: Pick<FoundItem, "label" | "record">,
  t: Translate,
  signal: AbortSignal,
): Promise<FoundItem[]> {
  const { record } = item;
  if (!record) return [];
  const { links, groups } = await post<InsideRecord>({ inside: record }, signal);

  return [
    ...links.map(({ kind, href }) => ({
      id: `inside:${kind}`,
      label: t(`command.inside.${kind}`),
      group: item.label,
      icon: insideIcons[kind],
      href,
      record,
    })),
    ...groups.flatMap((group) => toItems(group, t)),
  ];
}

/** In the body rather than the URL, so that nobody's name ends up in an access log. */
async function post<Result>(body: unknown, signal: AbortSignal): Promise<Result> {
  const response = await fetch("/api/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new Error(`Search failed with ${response.status}`);
  return (await response.json()) as Result;
}

function toQuickEntry(
  { title, subtitle, entry }: QuickEntryRow,
  index: number,
  t: Translate,
): QuickEntryItem {
  return {
    id: `quick-entry:${index}`,
    label: title,
    description: subtitle,
    group: t("command.quickEntry.group"),
    icon: entry ? Plus : Info,
    shortcut: entry ? t("command.quickEntry.save") : undefined,
    disabled: !entry,
    wraps: true,
    entry,
  };
}

function toItem(type: SearchResultType, item: SearchResultItem, group: string): FoundItem {
  return {
    id: `data:${type}:${item.id}`,
    label: item.title,
    description: [item.subtitle, item.hint].filter(Boolean).join(" · ") || undefined,
    badge: item.badge,
    group,
    icon: icons[type],
    href: item.href,
    hasInside: type === "person" || type === "project",
    // A time entry's id holds what somebody wrote, and nothing could look it up again.
    record: type === "my-time-entry" || type === "time-entry" ? undefined : { type, id: item.id },
  };
}

function toItems({ type, total, items, moreHref }: SearchResultGroup, t: Translate): FoundItem[] {
  const name = t(`command.dataGroups.${type}`);
  const group =
    total > items.length ? t("command.firstOf", { group: name, shown: items.length, total }) : name;
  const rows = items.map((item) => toItem(type, item, group));

  if (moreHref) {
    rows.push({
      id: `data:${type}:more`,
      label: t("command.showAll", { total }),
      group,
      icon: List,
      href: moreHref,
      onward: true,
    });
  }

  return rows;
}
