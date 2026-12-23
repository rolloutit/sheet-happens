"use client";

import { CalendarDays, Keyboard, LayoutGrid, List, Play, Plus, Square, Sun } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRegisterCommands, type PageCommand } from "@/src/components/layout/CommandRegistry";

import type { TimeView } from "./view";

type TimeCommandsInput = {
  stops: readonly TimeView[];
  timerRunning: boolean;
  hasAssignments: boolean;
  canCompose: boolean;
  onToday: () => void;
  onView: (view: TimeView) => void;
  onCompose: () => void;
  onTimer: () => void;
  onShortcuts: () => void;
};

const viewCommandKeys = {
  days: "commands.viewDays",
  weeks: "commands.viewWeeks",
  months: "commands.viewMonths",
} as const;
const viewIcons = { days: List, weeks: CalendarDays, months: LayoutGrid } as const;
const viewKeywords = {
  days: "nézet napok view days lista list",
  weeks: "nézet hetek view weeks naptár calendar",
  months: "nézet hónapok view months év year",
} as const;

/**
 * This page's commands in `⌘K`, searchable by name in both languages. `new-entry` and `timer` share
 * their ids with the shell's, which they replace: here they act in place instead of navigating.
 */
export function useTimeCommands({
  stops,
  timerRunning,
  hasAssignments,
  canCompose,
  onToday,
  onView,
  onCompose,
  onTimer,
  onShortcuts,
}: TimeCommandsInput) {
  const t = useTranslations("TimeTracking");
  const group = t("commands.group");

  const commands: PageCommand[] = [
    {
      id: "new-entry",
      label: t("commands.newEntry"),
      shortcut: "N",
      icon: Plus,
      group,
      keywords: ["új bejegyzés new entry log time hours idő rögzítése óra beírás felvitel"],
      disabled: !canCompose,
      run: onCompose,
    },
    {
      id: "timer",
      label: timerRunning ? t("commands.stopTimer") : t("commands.startTimer"),
      shortcut: "S",
      icon: timerRunning ? Square : Play,
      group,
      keywords: ["időmérő timer start stop indítása leállítása stopper"],
      disabled: !timerRunning && !canCompose,
      run: onTimer,
    },
  ];

  if (hasAssignments) {
    commands.push(
      {
        id: "time:today",
        label: t("commands.goToToday"),
        shortcut: "T",
        icon: Sun,
        group,
        keywords: ["ugrás a mai napra ma go to today"],
        run: onToday,
      },
      ...stops.map((view, index) => ({
        id: `time:view-${view}`,
        label: t(viewCommandKeys[view]),
        shortcut: String(index + 1),
        icon: viewIcons[view],
        group,
        keywords: [viewKeywords[view]],
        run: () => onView(view),
      })),
      {
        id: "time:shortcuts",
        label: t("commands.shortcuts"),
        shortcut: "?",
        icon: Keyboard,
        group,
        keywords: ["billentyűparancsok keyboard shortcuts gyorsbillentyű"],
        run: onShortcuts,
      },
    );
  }

  useRegisterCommands(commands);
}
