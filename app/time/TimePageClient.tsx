"use client";

import { AlertTriangle, CalendarDays, Check, Clock3, LayoutGrid, List, Plus } from "lucide-react";
import { LazyMotion, MotionConfig } from "motion/react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";

import { PeriodNavigator } from "@/src/components/sheet/PeriodNavigator";
import { ShortcutSheet } from "@/src/components/sheet/ShortcutSheet";
import { TimeViewPanel } from "@/src/components/sheet/TimeViewPanel";
import { TimeViewSkeleton } from "@/src/components/sheet/TimeViewSkeleton";
import { notify } from "@/src/components/sheet/Toast";
import { Button } from "@/src/components/ui/Button";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { formatDateLabel, type DurationDisplayFormat } from "@/src/lib/formatting";
import { useOverlayParam } from "@/src/lib/use-overlay-param";
import { useResourceSaver } from "@/src/lib/use-resource-saver";
import { useShortcutModifier } from "@/src/lib/use-shortcut-modifier";
import { cn } from "@/src/lib/utils";
import type {
  MemberMonthCalendar,
  MemberMonthOverview,
  MemberTimeDays,
  MemberTimeFrame,
  MemberYearOverview,
  TimeGridEntry,
  TimeGridWeek,
} from "@/src/server/time-tracking";

import {
  clearTimeEntryDraftAction,
  deleteTimeEntryAction,
  restoreTimeEntryAction,
  stopRunningTimerAction,
  switchRunningTimerAction,
  updateTimeEntryAction,
} from "./actions";
import type { TimeTrackingActionState } from "./actions.types";
import { DaysView } from "./DaysView";
import { DraftRestoreBanner } from "./DraftRestoreBanner";
import { EntryModal, type EntryModalState } from "./EntryModal";
import { DeclaredMonthView } from "./DeclaredMonthView";
import { MonthsView } from "./MonthsView";
import { TimerControl } from "./TimerControl";
import { TimerCreateDialog } from "./TimerCreateDialog";
import { ENTRY_OVERLAY_VALUE, TIME_OVERLAY_PARAM, TIMER_OVERLAY_VALUE } from "./time-overlays";
import { useDescriptionSuggestions } from "./use-description-suggestions";
import { useTimeCommands } from "./use-time-commands";
import { DurationDisplayContext, useDurationFormatting } from "./use-duration-formatting";
import {
  buildTimeHref,
  clampView,
  resolveTimeShortcut,
  resolveViewStops,
  type TimeView,
} from "./view";
import { predictPeriod, resolvePeriod } from "./periods";
import { useIdlePrefetch } from "./use-idle-prefetch";
import { WeeksView } from "./WeeksView";

const UNDO_TOAST_MS = 6_000;

/** What the server loaded for the view in the URL. */
export type TimePageData =
  | { view: "days"; days: MemberTimeDays }
  /** `frame` is the bar's half (assignments, timer, drafts); `month` only for a hybrid member. */
  | {
      view: "weeks";
      frame: MemberTimeFrame;
      calendar: MemberMonthCalendar;
      month: MemberMonthOverview | null;
    }
  | { view: "months"; frame: MemberTimeFrame; layout: "year"; year: MemberYearOverview }
  /* A declared-only member has no days to shade; their month carries the declaration form. */
  | { view: "months"; frame: MemberTimeFrame; layout: "declared"; month: MemberMonthOverview };

/** The entries and date bounds the entry dialog checks a day total and a date against. */
export type EntryScope = Pick<TimeGridWeek, "entries" | "weekStart" | "weekEnd">;

/** What the views get from the frame to act on entries. */
export type TimeViewActions = {
  pending: boolean;
  openEntry: (state: NonNullable<EntryModalState>, scope?: EntryScope) => void;
  deleteEntry: (entryId: string) => void;
  /** Moves an entry to another day, keeping its clock time and length. */
  moveEntry: (entry: Pick<TimeGridEntry, "id" | "localDate">, localDate: string) => void;
  continueEntry: (entry: Pick<TimeGridEntry, "projectId" | "description" | "billable">) => void;
  setEntryBillable: (entryId: string, billable: boolean) => void;
  stopTimer: () => void;
  run: (action: () => Promise<TimeTrackingActionState>) => void;
  notifyResult: (result: TimeTrackingActionState) => void;
};

type TimePageClientProps = {
  data: TimePageData;
  durationDisplayFormat: DurationDisplayFormat;
};

export function TimePageClient({ data, durationDisplayFormat }: TimePageClientProps) {
  const resourceSaver = useResourceSaver();

  return (
    <DurationDisplayContext.Provider value={durationDisplayFormat}>
      {/* The placeholder Weeks/Months bodies still animate their rows; no layout morphing. */}
      <MotionConfig reducedMotion={resourceSaver ? "always" : "user"}>
        <LazyMotion strict features={loadMotionFeatures}>
          <TimePageContent data={data} />
        </LazyMotion>
      </MotionConfig>
    </DurationDisplayContext.Provider>
  );
}

const loadMotionFeatures = () => import("./motion-features").then((module) => module.default);

type Notice = { tone: "success" | "error"; message: string } | null;

function TimePageContent({ data }: { data: TimePageData }) {
  const router = useRouter();
  const t = useTranslations("TimeTracking");
  const locale = useLocale();
  const pickerLabels = usePickerLabels();
  const { formatMinutesAsHours, durationDisplayFormat } = useDurationFormatting();
  const [isPending, startTransition] = useTransition();
  const [isNavigating, startNavigation] = useTransition();
  const [notice, setNotice] = useState<Notice>(null);
  const [entryModal, setEntryModal] = useState<{
    state: NonNullable<EntryModalState>;
    scope: EntryScope;
  } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [, setTimerOpen] = useOverlayParam(TIME_OVERLAY_PARAM, TIMER_OVERLAY_VALUE);
  /* `?new=entry`, how another page opens the entry dialog. On this page it opens from state. */
  const [entryRequested, setEntryRequested] = useOverlayParam(
    TIME_OVERLAY_PARAM,
    ENTRY_OVERLAY_VALUE,
  );
  const shortcutModifier = useShortcutModifier();
  /* Where a navigation is heading, shown on the click's own frame and dropped when it lands. */
  const [target, setTarget] = useOptimistic<{ view: TimeView; day: string | null } | null>(null);

  const period = resolvePeriod(data, t, locale);
  /* Every payload carries the frame's half: assignments, the timer, suggestions, the draft. */
  const frame = data.view === "days" ? data.days : data.frame;
  const defaultScope: EntryScope =
    data.view === "days"
      ? {
          entries: data.days.weeks.flatMap((week) => week.days.flatMap((day) => day.entries)),
          weekStart: data.days.rangeStart,
          weekEnd: data.days.rangeEnd,
        }
      : // Weeks and Months load no entries; the dialog projects day totals in Days only.
        { entries: [], weekStart: data.frame.weekStart, weekEnd: data.frame.weekEnd };
  const stops = useMemo(() => resolveViewStops(frame.projects), [frame.projects]);
  const view = clampView(data.view, stops);
  const shownView = target ? clampView(target.view, stops) : view;
  const predicted = target
    ? predictPeriod(
        { view: shownView, day: target.day },
        { todayIso: frame.todayIso, declaredOnly: !stops.includes("days") },
        t,
        locale,
      )
    : null;
  const trackedProjects = useMemo(
    () => frame.projects.filter((project) => project.trackingMode === "TRACKED"),
    [frame.projects],
  );
  const recentProjects = frame.recentProjects.filter((project) =>
    trackedProjects.some((tracked) => tracked.projectId === project.projectId),
  );
  const descriptionSuggestions = useDescriptionSuggestions(frame.descriptionSuggestions);
  const hasAssignments = frame.projects.length > 0;
  const canLog = trackedProjects.length > 0;
  const defaultEntryDate =
    frame.todayIso >= defaultScope.weekStart && frame.todayIso <= defaultScope.weekEnd
      ? frame.todayIso
      : defaultScope.weekStart;

  /* ------------------------------------------------------------------------------------------ */
  /* Navigation                                                                                 */
  /* ------------------------------------------------------------------------------------------ */

  function navigate(next: TimeView, day: string | null) {
    setNotice(null);
    startNavigation(() => {
      setTarget({ view: next, day });
      router.push(buildTimeHref(next, day) as Route);
    });
  }

  function step(direction: "previous" | "next") {
    const target = direction === "previous" ? period.previousDay : period.nextDay;
    if (target) navigate(view, target);
  }

  function goToToday() {
    if (!period.atToday) navigate(view, null);
  }

  /** A view switch keeps the anchor only when the URL named one; otherwise it stays on today. */
  function switchView(next: TimeView) {
    if (next === view) return;
    const params = new URLSearchParams(window.location.search);
    navigate(next, params.get("day") ?? params.get("week"));
  }

  useIdlePrefetch(view, period.key, () => {
    const params = new URLSearchParams(window.location.search);
    const anchor = params.get("day") ?? params.get("week");
    return [
      ...stops.filter((stop) => stop !== view).map((stop) => buildTimeHref(stop, anchor)),
      buildTimeHref(view, period.previousDay),
    ];
  });

  /* ------------------------------------------------------------------------------------------ */
  /* Mutations                                                                                  */
  /* ------------------------------------------------------------------------------------------ */

  function notifyResult(result: TimeTrackingActionState) {
    setNotice({ tone: result.status === "success" ? "success" : "error", message: result.message });
    if (result.status === "success") router.refresh();
  }

  function run(action: () => Promise<TimeTrackingActionState>) {
    startTransition(async () => {
      notifyResult(await action());
    });
  }

  function openEntry(state: NonNullable<EntryModalState>, scope: EntryScope = defaultScope) {
    setEntryModal({ state, scope });
  }

  function newEntryState(localDate = defaultEntryDate): NonNullable<EntryModalState> {
    return {
      mode: "create",
      source: "FORM",
      projectId: recentProjects[0]?.projectId ?? trackedProjects[0]?.projectId ?? "",
      localDate,
      durationMinutes: 60,
    };
  }

  function openNewEntry() {
    if (canLog) openEntry(newEntryState());
  }

  const shownEntryModal =
    entryModal ??
    (entryRequested && canLog ? { state: newEntryState(), scope: defaultScope } : null);

  function closeEntryModal() {
    setEntryModal(null);
    if (entryRequested) setEntryRequested(false);
  }

  /** Undoable for six seconds: Undo is a real, audited restore, so nothing waits on a timer. */
  function deleteEntry(entryId: string) {
    startTransition(async () => {
      const result = await deleteTimeEntryAction({ timeEntryId: entryId });

      if (result.status !== "success") {
        setNotice({ tone: "error", message: result.message });
        return;
      }

      router.refresh();
      notify("info", t("undo.deleted"), {
        duration: UNDO_TOAST_MS,
        action: {
          label: t("undo.action"),
          onClick: () => {
            startTransition(async () => {
              const restored = await restoreTimeEntryAction({ timeEntryId: entryId });
              if (restored.status === "success") {
                router.refresh();
                notify("success", t("undo.restored"));
              } else {
                notify("error", restored.message);
              }
            });
          },
        },
      });
    });
  }

  /** Undoable like a delete: Undo is the same move back, checked and audited the same way. */
  function moveEntry(entry: Pick<TimeGridEntry, "id" | "localDate">, localDate: string) {
    startTransition(async () => {
      const result = await updateTimeEntryAction({ timeEntryId: entry.id, localDate });

      if (result.status !== "success") {
        setNotice({ tone: "error", message: result.message });
        return;
      }

      setNotice(null);
      router.refresh();
      notify("info", t("undo.moved", { date: formatDateLabel(localDate, locale) }), {
        duration: UNDO_TOAST_MS,
        action: {
          label: t("undo.action"),
          onClick: () => {
            startTransition(async () => {
              const undone = await updateTimeEntryAction({
                timeEntryId: entry.id,
                localDate: entry.localDate,
              });
              if (undone.status === "success") {
                router.refresh();
                notify("success", t("undo.movedBack"));
              } else {
                notify("error", undone.message);
              }
            });
          },
        },
      });
    });
  }

  /** ▷ on a row: a timer with that entry's project and description, replacing a running one. */
  function continueEntry(entry: Pick<TimeGridEntry, "projectId" | "description" | "billable">) {
    run(() =>
      switchRunningTimerAction({
        projectId: entry.projectId,
        description: entry.description,
        billable: entry.billable,
      }),
    );
  }

  function setEntryBillable(entryId: string, billable: boolean) {
    run(() => updateTimeEntryAction({ timeEntryId: entryId, billable }));
  }

  function stopTimer() {
    run(stopRunningTimerAction);
  }

  function toggleTimer() {
    if (frame.runningTimer) stopTimer();
    else if (canLog) setTimerOpen(true);
  }

  /* Stable callbacks, so the loaded view below is not re-rendered by a click's optimistic state —
     re-rendering a year of calendars is most of what a pending switch would otherwise cost. */
  const latest = useRef({
    openEntry,
    deleteEntry,
    moveEntry,
    continueEntry,
    setEntryBillable,
    stopTimer,
    run,
    notifyResult,
    navigate,
  });
  useEffect(() => {
    latest.current = {
      openEntry,
      deleteEntry,
      moveEntry,
      continueEntry,
      setEntryBillable,
      stopTimer,
      run,
      notifyResult,
      navigate,
    };
  });
  const actions = useMemo<TimeViewActions>(
    () => ({
      pending: isPending,
      openEntry: (state, scope) => latest.current.openEntry(state, scope),
      deleteEntry: (entryId) => latest.current.deleteEntry(entryId),
      moveEntry: (entry, localDate) => latest.current.moveEntry(entry, localDate),
      continueEntry: (entry) => latest.current.continueEntry(entry),
      setEntryBillable: (entryId, billable) => latest.current.setEntryBillable(entryId, billable),
      stopTimer: () => latest.current.stopTimer(),
      run: (action) => latest.current.run(action),
      notifyResult: (result) => latest.current.notifyResult(result),
    }),
    [isPending],
  );
  const onNavigate = useCallback(
    (next: TimeView, day: string | null) => latest.current.navigate(next, day),
    [],
  );

  /* ------------------------------------------------------------------------------------------ */
  /* Keyboard and commands                                                                      */
  /* ------------------------------------------------------------------------------------------ */

  const keyHandlers = useRef({ switchView, step, goToToday, openNewEntry, toggleTimer });
  useEffect(() => {
    keyHandlers.current = { switchView, step, goToToday, openNewEntry, toggleTimer };
  });

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const shortcut = resolveTimeShortcut(event, stops);
      if (!shortcut) return;

      const handlers = keyHandlers.current;
      event.preventDefault();
      switch (shortcut.type) {
        case "view":
          handlers.switchView(shortcut.view);
          break;
        case "period":
          handlers.step(shortcut.direction);
          break;
        case "today":
          handlers.goToToday();
          break;
        case "compose":
          handlers.openNewEntry();
          break;
        case "timer":
          handlers.toggleTimer();
          break;
        case "help":
          setShortcutsOpen(true);
          break;
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [stops]);

  useTimeCommands({
    stops,
    timerRunning: Boolean(frame.runningTimer),
    hasAssignments,
    canCompose: canLog,
    onToday: goToToday,
    onView: switchView,
    onCompose: openNewEntry,
    onTimer: toggleTimer,
    onShortcuts: () => setShortcutsOpen(true),
  });

  const unit = period.unit;
  const shortcutGroups = [
    {
      id: "view",
      title: t("shortcuts.groupView"),
      rows: stops.map((stop, index) => ({
        keys: [String(index + 1)],
        label: t(`shortcuts.${stop}`),
      })),
    },
    {
      id: "move",
      title: t("shortcuts.groupMove"),
      rows: [
        { keys: ["←", "K"], label: t("shortcuts.previous", { unit }) },
        { keys: ["→", "J"], label: t("shortcuts.next", { unit }) },
        { keys: ["T"], label: t("shortcuts.today") },
      ],
    },
    {
      id: "add",
      title: t("shortcuts.groupAdd"),
      rows: [
        { keys: ["N"], label: t("actions.newEntry") },
        { keys: ["?"], label: t("shortcuts.help") },
        { keys: [shortcutModifier.hint("K")], label: t("shortcuts.palette") },
      ],
    },
    {
      id: "timer",
      title: t("shortcuts.groupTimer"),
      rows: [{ keys: ["S"], label: t("shortcuts.timer") }],
    },
  ];

  /* ------------------------------------------------------------------------------------------ */
  /* Frame                                                                                      */
  /* ------------------------------------------------------------------------------------------ */

  const tabIcons = { days: List, weeks: CalendarDays, months: LayoutGrid } as const;
  const tabs = stops.map((stop, index) => ({
    value: stop,
    label: t(`tabs.${stop}`),
    icon: tabIcons[stop],
    shortcut: String(index + 1),
    href: buildTimeHref(stop),
  }));

  const shown = predicted ?? period;
  const navigator = (
    <PeriodNavigator
      label={shown.label}
      periodKey={shown.key}
      direction={0}
      atToday={shown.atToday}
      month={shown.month}
      locale={locale}
      // Wide enough for a fortnight across a year end, so ‹ › and Today never move.
      labelClassName="text-center sm:w-[14.75rem]"
      labels={{
        previous: t("period.previous", { unit: shown.unit }),
        next: t("period.next", { unit: shown.unit }),
        today: t("period.today"),
        atToday: t("period.atToday"),
        pick: t("period.pick"),
        monthPicker: pickerLabels.month,
      }}
      shortcuts={{ previous: "←", next: "→", today: "T" }}
      disabled={isNavigating}
      nextDisabled={predicted ? predicted.nextDisabled : period.nextDay === null}
      onPrevious={() => step("previous")}
      onNext={() => step("next")}
      onToday={goToToday}
      onPickMonth={(month) => navigate(view, period.dayForMonth(month))}
    />
  );

  /* A fixed width from `sm` up, so a new figure never shifts the bar or makes it wrap. */
  const total = (
    <p className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap sm:w-[13rem] sm:justify-end">
      <span
        className={cn(
          "font-ui text-lg font-bold tabular-nums sm:text-xl",
          predicted ? "text-subtle-foreground" : "text-foreground",
        )}
      >
        {predicted ? "–" : formatMinutesAsHours(period.totalMinutes)}
        {durationDisplayFormat === "DECIMAL_HOURS" ? " h" : ""}
      </span>
      <span className="min-w-0 truncate font-ui text-xs font-medium text-muted-foreground">
        {shown.totalCaption}
      </span>
    </p>
  );

  const loadedBody = useMemo<ReactNode>(
    () =>
      data.view === "days" && view === "days" ? (
        <DaysView key={data.days.anchorDay} days={data.days} actions={actions} />
      ) : data.view === "weeks" && view === "weeks" ? (
        <WeeksView
          key={data.calendar.monthStart}
          frame={data.frame}
          calendar={data.calendar}
          month={data.month}
          actions={actions}
          onNavigate={onNavigate}
        />
      ) : data.view === "months" && data.layout === "year" ? (
        <MonthsView key={data.year.year} year={data.year} onNavigate={onNavigate} />
      ) : data.view === "months" ? (
        <DeclaredMonthView frame={data.frame} month={data.month} actions={actions} />
      ) : null,
    [actions, data, onNavigate, view],
  );

  return (
    <div className="grid min-w-0 gap-4">
      {notice ? (
        <div
          role="status"
          className={cn(
            "flex min-w-0 items-start gap-2 rounded-[var(--radius-md)] border px-4 py-3 text-sm font-medium",
            notice.tone === "success"
              ? "border-success/35 bg-success-soft text-success"
              : "border-destructive/35 bg-destructive-soft text-destructive",
          )}
        >
          {notice.tone === "success" ? (
            <Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 [overflow-wrap:anywhere]">{notice.message}</span>
        </div>
      ) : null}

      {frame.entryDraft && !shownEntryModal && canLog ? (
        <DraftRestoreBanner
          updatedAt={frame.entryDraft.updatedAt}
          onDiscard={() => {
            const draftKey = frame.entryDraft?.draftKey;
            if (draftKey) run(() => clearTimeEntryDraftAction({ draftKey }));
          }}
          onRestore={() => {
            const draft = frame.entryDraft;
            if (!draft) return;
            const known = trackedProjects.some((p) => p.projectId === draft.payload.projectId);
            openEntry({
              mode: "create",
              source: draft.payload.source,
              projectId: known ? draft.payload.projectId : (trackedProjects[0]?.projectId ?? ""),
              localDate: draft.payload.localDate,
              durationMinutes: 60,
              durationText: draft.payload.durationText,
              description: draft.payload.description,
              billable: draft.payload.billable,
              timingMode: draft.payload.timingMode,
              startTime: draft.payload.startTime,
              endTime: draft.payload.endTime,
              prefill: draft.payload.prefill,
              draftKey: draft.draftKey,
            });
          }}
        />
      ) : null}

      {hasAssignments ? (
        <TimeViewPanel
          tabs={tabs}
          value={shownView}
          labels={{ tabs: t("tabs.label"), zoomHint: t("tabs.zoomHint") }}
          navigator={navigator}
          total={total}
          timer={
            <TimerControl
              runningTimer={frame.runningTimer}
              disabled={isPending}
              canStart={canLog}
              onStart={() => setTimerOpen(true)}
              onStop={stopTimer}
            />
          }
          action={
            canLog ? (
              <Button
                type="button"
                variant="ghost"
                icon={Plus}
                disabled={isPending}
                aria-label={t("actions.newEntry")}
                className="border border-border"
                onClick={() => openNewEntry()}
              >
                {t("actions.entryShort")}
              </Button>
            ) : null
          }
          pending={isNavigating && !target}
          onTabClick={(value, event) => {
            event.preventDefault();
            switchView(value as TimeView);
          }}
        >
          {/* A cached view lands within a few frames, so the old body stays for 120 ms before the
              skeleton covers it: a fast switch never flashes. The wrapper is always there, so
              the old body is never remounted by the switch itself. */}
          <div className="grid min-w-0 [&>*]:[grid-area:1/1]">
            <div
              inert={target ? true : undefined}
              className={cn("min-w-0", target && "time-pending-old")}
            >
              {loadedBody}
            </div>
            {target ? (
              <TimeViewSkeleton
                className="time-pending-skeleton"
                view={shownView}
                label={t("tabs.loading", { view: t(`tabs.${shownView}`) })}
              />
            ) : null}
          </div>
        </TimeViewPanel>
      ) : (
        <div className="rounded-[var(--radius-lg)] border border-border bg-card px-6 py-12 text-center">
          <div className="mx-auto grid size-12 place-items-center rounded-full bg-secondary text-muted-foreground">
            <Clock3 className="size-6" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-lg font-semibold">{t("empty.title")}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">
            {t("empty.description")}
          </p>
        </div>
      )}

      <ShortcutSheet
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
        groups={shortcutGroups}
        labels={{
          title: t("shortcuts.title"),
          description: t("shortcuts.description"),
          close: t("actions.close"),
          keyHeader: t("shortcuts.keyHeader"),
          actionHeader: t("shortcuts.actionHeader"),
        }}
      />

      <TimerCreateDialog
        projects={trackedProjects}
        recentProjects={recentProjects}
        suggestions={descriptionSuggestions}
        onStarted={notifyResult}
      />

      {shownEntryModal ? (
        <EntryModal
          state={shownEntryModal.state}
          week={shownEntryModal.scope}
          todayIso={frame.todayIso}
          projects={trackedProjects}
          suggestions={descriptionSuggestions}
          onClose={closeEntryModal}
          onDone={(result) => {
            if (result.status === "success") closeEntryModal();
            notifyResult(result);
          }}
          t={t}
        />
      ) : null}
    </div>
  );
}
