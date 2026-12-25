import {
  Bell,
  BadgeDollarSign,
  Braces,
  CalendarPlus,
  ChartNoAxesCombined,
  FolderPlus,
  HelpCircle,
  Languages,
  LogOut,
  Monitor,
  Moon,
  Play,
  Plug,
  Plus,
  Settings,
  Square,
  Sun,
  UserPlus,
  UserX,
  Users,
} from "lucide-react";

import type { CommandPaletteItem } from "../CommandPalette";
import {
  isNavItemVisibleForAccess,
  navItems,
  type AppShellProfile,
  type AppShellRole,
} from "./shell-nav";

/** What the shell does itself. Everything else in the palette is a link. */
export type ShellCommandAction =
  | "stop-timer"
  | "theme-light"
  | "theme-dark"
  | "theme-system"
  | "language-hu"
  | "language-en"
  | "sign-out";

export type ShellCommand = CommandPaletteItem &
  ({ href: string; action?: undefined } | { href?: undefined; action: ShellCommandAction });

type Translate = (key: string, values?: Record<string, string>) => string;

type ShellCommandsInput = {
  /** Translator of the `AppShell` namespace. */
  t: Translate;
  /** Translator of the `Settings` namespace, so a section is called what its page calls it. */
  tSettings: Translate;
  role: AppShellRole;
  profile: AppShellProfile;
  language: string;
  timerRunning: boolean;
  /** A stop is on its way to the server; a second one would only report that nothing is running. */
  timerStopping: boolean;
};

/**
 * What each command also answers to, in both languages whichever is active.
 *
 * Search data rather than copy, which is why it is not in `messages/`: nothing here is ever shown.
 * `shell-commands.test.ts` checks that every command is found by its label in the other language.
 */
const keywords: Record<string, string> = {
  "new-entry": "új bejegyzés new entry log time hours idő rögzítése óra beírás felvitel munkaidő",
  timer: "időmérő timer start stop indítása leállítása stopper óra mérés",
  "record-leave":
    "szabadság felvitele add leave vacation holiday sick szabi betegszabadság táppénz",
  "record-leave-admin":
    "szabadság felvitele másnak add leave for someone vacation holiday sick szabi betegszabadság táppénz",
  "invite-member":
    "tag meghívása invite member meghívó meghívás új ember munkatárs kolléga user people person add",
  "new-project": "új projekt new project create létrehozás",
  "new-group": "új projektcsoport csoport new project group create létrehozás",
  "bulk-assign":
    "tömeges hozzárendelés bulk assign assignment members projekt project emberek people",
  "theme-light": "világos téma light theme mode mód megjelenés appearance",
  "theme-dark": "sötét téma dark theme mode mód megjelenés appearance",
  "theme-system": "rendszer szerinti téma system theme mode mód megjelenés appearance",
  "language-hu": "váltás magyarra switch to hungarian magyar nyelv language",
  "language-en": "váltás angolra switch to english angol nyelv language",
  "sign-out": "kijelentkezés sign out log out logout kilépés",

  "page:dashboard": "irányítópult dashboard kezdőlap home főoldal áttekintés overview",
  "page:time": "időkövetés time tracking hours órák bejegyzések entries munkaidő",
  "page:timesheets": "timesheet timesheets havi elszámolás számla invoice monthly beküldés submit",
  "page:payslips": "bérjegyzékek payslips bérpapír fizetési papír fizetés salary",
  "page:leave": "szabadság leave szabi vacation holiday betegszabadság sick távollét absence",
  "page:review":
    "jóváhagyás approvals timesheet timesheets számla számlák invoice invoices review ellenőrzés",
  "page:reports": "riportok reports jelentés kimutatás export pdf",
  "page:projects": "projektek projects csoportok groups hozzárendelések assignments",
  "page:people": "emberek people tagok members felhasználók users munkatársak kollégák staff",
  "page:rates":
    "díjak és bérek rates and pay óradíjak hourly ügyféldíjak client megrendelők orders alapbér salary költség cost",
  "page:declared-hours": "bevallott órák declared hours igazolás proof havi monthly",
  "page:payslips-admin": "bérjegyzékek payslips bérpapír fizetési papír feltöltés upload salary",
  "page:leave-admin":
    "szabadságok leave szabi vacation holiday betegszabadság táppénz sick keret allowance távollét",
  "page:attendance": "munkaidő nyilvántartás attendance jelenléti ív könyvelő accountant",
  "page:audit": "napló audit log history előzmények események",
  "page:system": "rendszer system állapot status health ellenőrzés check",
  "page:info": "információs oldal information page info üdvözlő welcome szerkesztés edit",
  "page:revenue": "bevételi riport revenue report bevétel ügyféldíj client rate projektdíj fee",
  "page:margin":
    "árrés riport margin report haszon profit költség cost árfolyam exchange rate járulék contribution",
  "page:quick":
    "quick szétosztás split költségtípus cost type párosítás pairing bérjegyzék payslip hiányzó számla missing invoice könyvelés booking",
  "page:inactive-people":
    "inaktív emberek inactive people archiválás archive anonimizálás anonymize törlés gdpr",
  "page:my-rates": "saját óradíjaim my rates óradíj hourly",
  "page:notifications": "értesítések notifications üzenetek messages",
  "page:settings": "beállítások settings profil profile preferences",
  "page:help": "súgó help segítség",
  "page:manual": "súgó kézikönyv help manual útmutató guide leírás docs documentation",
  "page:connector": "súgó claude connector help mcp ai csatlakozás connect",
  "page:api": "súgó rest api help fejlesztő developer endpoint",

  "settings:profile": "beállítások profil settings profile név name kép picture avatar",
  "settings:security":
    "beállítások biztonság és belépés settings security and sign-in jelszó password passkey kétlépcsős two factor 2fa totp google",
  "settings:connectedApps":
    "beállítások összekötött alkalmazások settings connected apps claude mcp",
  "settings:apiTokens": "beállítások api tokenek settings api tokens kulcs key",
  "settings:preferences":
    "beállítások settings preferences időzóna timezone időformátum format display",
  "settings:notifications":
    "beállítások értesítések settings notifications emlékeztető reminder email slack",
  "settings:payroll": "beállítások könyvelő settings accountant payroll bérszámfejtés",
};

/** Every page and function the member may use, whatever page is open. */
export function buildShellCommands({
  t,
  tSettings,
  role,
  profile,
  language,
  timerRunning,
  timerStopping,
}: ShellCommandsInput): ShellCommand[] {
  const isAdmin = role === "admin";
  const actionsGroup = t("command.groups.actions");
  const pagesGroup = t("command.groups.pages");
  const adminPage = t("roles.admin");

  const commands: (ShellCommand | false)[] = [
    {
      id: "new-entry",
      label: t("command.actions.newEntry"),
      icon: Plus,
      group: actionsGroup,
      href: "/time?new=entry",
    },
    timerRunning
      ? {
          id: "timer",
          label: t("timer.stop"),
          icon: Square,
          group: actionsGroup,
          action: "stop-timer",
          disabled: timerStopping,
        }
      : {
          id: "timer",
          label: t("command.actions.startTimer"),
          icon: Play,
          group: actionsGroup,
          href: "/time?new=timer",
        },
    profile === "employee" && {
      id: "record-leave",
      label: t("command.actions.recordLeave"),
      icon: CalendarPlus,
      group: actionsGroup,
      href: "/leave?new=leave",
    },
    isAdmin && {
      id: "record-leave-admin",
      label: t("command.actions.recordLeaveAdmin"),
      icon: CalendarPlus,
      group: actionsGroup,
      href: "/admin/leave?new=leave",
    },
    isAdmin && {
      id: "invite-member",
      label: t("command.actions.inviteMember"),
      icon: UserPlus,
      group: actionsGroup,
      href: "/admin/people?new=member",
    },
    isAdmin && {
      id: "new-project",
      label: t("command.actions.newProject"),
      icon: FolderPlus,
      group: actionsGroup,
      href: "/admin/projects?new=project",
    },
    isAdmin && {
      id: "new-group",
      label: t("command.actions.newGroup"),
      icon: FolderPlus,
      group: actionsGroup,
      href: "/admin/projects?new=group",
    },
    isAdmin && {
      id: "bulk-assign",
      label: t("command.actions.bulkAssign"),
      icon: Users,
      group: actionsGroup,
      href: "/admin/projects?new=assignments",
    },

    ...navItems
      .filter((item) => item.group === "main" || isAdmin)
      .filter((item) => isNavItemVisibleForAccess(item, { role, profile }))
      .map((item) => ({
        id: `page:${item.id}`,
        label: t(item.labelKey),
        // "Payslips" is both a member's own page and an admin one.
        description: item.group === "admin" ? adminPage : undefined,
        icon: item.icon,
        group: pagesGroup,
        href: item.href,
      })),
    isAdmin && {
      id: "page:revenue",
      label: t("command.pages.revenue"),
      description: adminPage,
      icon: ChartNoAxesCombined,
      group: pagesGroup,
      searchOnly: true,
      href: "/admin/reports/revenue",
    },
    isAdmin && {
      id: "page:margin",
      label: t("command.pages.margin"),
      description: adminPage,
      icon: ChartNoAxesCombined,
      group: pagesGroup,
      searchOnly: true,
      href: "/admin/reports/margin",
    },
    isAdmin && {
      id: "page:quick",
      label: t("command.pages.quick"),
      description: adminPage,
      icon: ChartNoAxesCombined,
      group: pagesGroup,
      searchOnly: true,
      href: "/admin/reports/quick",
    },
    isAdmin && {
      id: "page:inactive-people",
      label: t("command.pages.inactivePeople"),
      description: adminPage,
      icon: UserX,
      group: pagesGroup,
      searchOnly: true,
      href: "/admin/people/inactive",
    },
    {
      id: "page:my-rates",
      label: t("userMenu.myRates"),
      icon: BadgeDollarSign,
      group: pagesGroup,
      href: "/rates",
    },
    {
      id: "page:notifications",
      label: t("notifications.menu"),
      icon: Bell,
      group: pagesGroup,
      href: "/notifications",
    },
    {
      id: "page:settings",
      label: t("nav.settings"),
      icon: Settings,
      group: pagesGroup,
      href: "/settings",
    },
    {
      id: "page:help",
      label: t("help"),
      icon: HelpCircle,
      group: pagesGroup,
      href: "/help",
    },
    ...(
      [
        ["manual", HelpCircle],
        ["connector", Plug],
        ["api", Braces],
      ] as const
    ).map(([tab, icon]) => ({
      id: `page:${tab}`,
      label: t(`command.pages.${tab}`),
      icon,
      group: pagesGroup,
      searchOnly: true,
      href: `/help?tab=${tab}`,
    })),

    ...[
      "profile",
      "security",
      "connectedApps",
      "apiTokens",
      "preferences",
      ...(isAdmin ? ["notifications", "payroll"] : []),
    ].map((section) => ({
      id: `settings:${section}`,
      label: t("command.settingsSection", { section: tSettings(`sections.${section}`) }),
      icon: Settings,
      group: pagesGroup,
      searchOnly: true,
      href: `/settings?section=${section}`,
    })),

    ...(
      [
        ["theme-light", "themeLight", Sun],
        ["theme-dark", "themeDark", Moon],
        ["theme-system", "themeSystem", Monitor],
      ] as const
    ).map(([action, labelKey, icon]) => ({
      id: action,
      label: t(`command.actions.${labelKey}`),
      icon,
      group: actionsGroup,
      searchOnly: true,
      action,
    })),
    language === "hu"
      ? {
          id: "language-en",
          label: t("command.actions.languageEn"),
          icon: Languages,
          group: actionsGroup,
          searchOnly: true,
          action: "language-en",
        }
      : {
          id: "language-hu",
          label: t("command.actions.languageHu"),
          icon: Languages,
          group: actionsGroup,
          searchOnly: true,
          action: "language-hu",
        },
    {
      id: "sign-out",
      label: t("userMenu.signOut"),
      icon: LogOut,
      group: actionsGroup,
      searchOnly: true,
      action: "sign-out",
    },
  ];

  return commands
    .filter((command) => command !== false)
    .map((command) => ({ ...command, keywords: [keywords[command.id] ?? ""] }));
}
