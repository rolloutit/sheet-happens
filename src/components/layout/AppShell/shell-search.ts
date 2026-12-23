import {
  BadgeDollarSign,
  CalendarCheck,
  CalendarDays,
  ChartColumn,
  ClipboardCheck,
  Clock,
  FileText,
  Folder,
  FolderKanban,
  History,
  List,
  ReceiptText,
  Send,
  User,
  UserCheck,
  type LucideIcon,
} from "lucide-react";

import type { SearchResultGroup, SearchResultType } from "@/src/server/search";
import type { CommandPaletteItem } from "../CommandPalette";

export type FoundItem = CommandPaletteItem & { href: string; action?: undefined };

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
};

/** A single letter matches nearly everything; the server refuses it too. */
const MIN_QUERY_LENGTH = 2;
/** What the server accepts. Nothing it could find is this long. */
const MAX_QUERY_LENGTH = 120;

/**
 * The palette's data search. The server decides from the session what may be found; `isAdmin` only
 * adds the way to the audit log, which is searched on its own page.
 */
export async function searchShellData({
  query,
  signal,
  isAdmin,
  t,
}: {
  query: string;
  signal: AbortSignal;
  isAdmin: boolean;
  t: Translate;
}): Promise<FoundItem[]> {
  if (query.length < MIN_QUERY_LENGTH) return [];

  // In the body rather than the URL, so that nobody's name ends up in an access log.
  const response = await fetch("/api/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: query.slice(0, MAX_QUERY_LENGTH) }),
    signal,
  });
  if (!response.ok) throw new Error(`Search failed with ${response.status}`);

  const { groups } = (await response.json()) as { groups: SearchResultGroup[] };
  const items = groups.flatMap((group) => toItems(group, t));

  if (isAdmin) {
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

function toItems({ type, total, items, moreHref }: SearchResultGroup, t: Translate): FoundItem[] {
  const name = t(`command.dataGroups.${type}`);
  const group =
    total > items.length ? t("command.firstOf", { group: name, shown: items.length, total }) : name;
  const rows: FoundItem[] = items.map((item) => ({
    id: `data:${type}:${item.id}`,
    label: item.title,
    description: [item.subtitle, item.hint].filter(Boolean).join(" · ") || undefined,
    badge: item.badge,
    group,
    icon: icons[type],
    href: item.href,
  }));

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
