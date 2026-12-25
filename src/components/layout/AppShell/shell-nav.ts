import {
  Activity,
  BarChart3,
  BookOpen,
  CalendarClock,
  CalendarDays,
  CalendarRange,
  Clock3,
  FileSpreadsheet,
  FolderKanban,
  LayoutDashboard,
  Palmtree,
  ReceiptText,
  ScrollText,
  Users,
  WalletCards,
} from "lucide-react";

import type { AppShellProps } from "./AppShell.types";

export type AppShellRole = NonNullable<AppShellProps["role"]>;
export type AppShellProfile = NonNullable<AppShellProps["profile"]>;

/** The pages of the app, shared by the sidebar, the bottom bar and the `⌘K` palette. */
export const navItems = [
  {
    id: "dashboard",
    labelKey: "nav.dashboard",
    icon: LayoutDashboard,
    group: "main",
    href: "/dashboard",
  },
  { id: "time", labelKey: "nav.time", icon: Clock3, group: "main", href: "/time" },
  {
    id: "timesheets",
    labelKey: "nav.timesheets",
    icon: CalendarDays,
    group: "main",
    href: "/timesheets",
    profiles: ["contractor"],
  },
  {
    id: "payslips",
    labelKey: "nav.payslips",
    icon: ReceiptText,
    group: "main",
    href: "/payslips",
    profiles: ["employee"],
  },
  {
    id: "leave",
    labelKey: "nav.leave",
    icon: Palmtree,
    group: "main",
    href: "/leave",
    profiles: ["employee"],
  },
  {
    id: "review",
    labelKey: "nav.review",
    icon: WalletCards,
    group: "admin",
    href: "/admin/timesheets",
  },
  {
    id: "reports",
    labelKey: "nav.reports",
    icon: BarChart3,
    group: "admin",
    href: "/admin/reports",
  },
  {
    id: "projects",
    labelKey: "nav.projects",
    icon: FolderKanban,
    group: "admin",
    href: "/admin/projects",
  },
  { id: "people", labelKey: "nav.people", icon: Users, group: "admin", href: "/admin/people" },
  { id: "rates", labelKey: "nav.rates", icon: WalletCards, group: "admin", href: "/admin/rates" },
  {
    id: "declared-hours",
    labelKey: "nav.declaredHours",
    icon: CalendarClock,
    group: "admin",
    href: "/admin/declared-hours",
  },
  {
    id: "payslips-admin",
    labelKey: "nav.payslips",
    icon: ReceiptText,
    group: "admin",
    href: "/admin/payslips",
  },
  {
    id: "leave-admin",
    labelKey: "nav.leaveAdmin",
    icon: CalendarRange,
    group: "admin",
    href: "/admin/leave",
  },
  {
    id: "attendance",
    labelKey: "nav.attendance",
    icon: FileSpreadsheet,
    group: "admin",
    href: "/admin/attendance",
  },
  { id: "audit", labelKey: "nav.audit", icon: ScrollText, group: "admin", href: "/admin/audit" },
  { id: "system", labelKey: "nav.system", icon: Activity, group: "admin", href: "/admin/system" },
  { id: "info", labelKey: "nav.info", icon: BookOpen, group: "admin", href: "/admin/info" },
] as const;

/** Every page the shell can be on: those of the navigation, and those opened from elsewhere. */
export type ShellPageId =
  (typeof navItems)[number]["id"] | "help" | "settings" | "my-rates" | "notifications";

export function isNavItemVisibleForAccess(
  item: (typeof navItems)[number],
  access: {
    role: AppShellRole;
    profile: AppShellProfile;
  },
) {
  const roleAllowed =
    !("roles" in item) || (item.roles as readonly AppShellRole[]).includes(access.role);
  const profileAllowed =
    !("profiles" in item) || (item.profiles as readonly AppShellProfile[]).includes(access.profile);

  return roleAllowed && profileAllowed;
}
