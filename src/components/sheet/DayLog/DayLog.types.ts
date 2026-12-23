import type { ReactNode } from "react";

import type { DurationDisplayFormat } from "@/src/lib/formatting";

export type DayLogEntry = {
  id: string;
  description: string;
  projectName: string;
  projectColor: string;
  /** `HH:mm`, or `null` for a duration-only entry, which shows `—`. */
  startTime: string | null;
  endTime: string | null;
  durationMinutes: number;
  /** Billed to the client. Absent on an internal project, where the question does not arise. */
  billable?: boolean;
  /** A submitted timesheet holds it: no edit, no delete — continue still works. */
  locked: boolean;
  /** Its week is closed for logging: the same read-only row as `locked`, explained differently. */
  closed?: boolean;
  /** An administrator corrected it; the edit dialog says who and why. */
  adminModified?: boolean;
  /** `Long continuous session`, `Overlaps another entry` — read out, shown as one mark. */
  warnings?: string[];
};

export type DayLogDay = {
  isoDate: string;
  /** `Tue, Nov 10` */
  label: string;
  /** `Tuesday, November 10, 2026` — the region's accessible name. */
  fullLabel: string;
  today: boolean;
  weekend: boolean;
  locked: boolean;
  /** The weekly lock closed the day: no new entry; an admin can reopen it. */
  closed?: boolean;
  onLeave: boolean;
  /**
   * The public holiday's name in the reader's language. Shown beside the date and in the day's
   * accessible name; an empty holiday folds like a weekend instead of warning. It still takes
   * entries.
   */
  holiday?: string | null;
  /** After today. Only a day that already holds entries is listed; it takes no new one. */
  future?: boolean;
  /**
   * The day's own target, in place of `capacityMinutes`. `0` is a day off: no progress bar, and an
   * empty one folds like a weekend.
   */
  targetMinutes?: number;
  totalMinutes: number;
  entries: DayLogEntry[];
};

export type DayLogWeek = {
  weekStart: string;
  /** `Week 46 · Nov 9 – 15` */
  heading: string;
  totalMinutes: number;
  days: DayLogDay[];
};

export type DayLogRunningTimer = {
  description: string;
  projectName: string;
  projectColor: string;
  /** `13:15` */
  startTime: string;
  elapsedLabel: string;
  billable?: boolean;
};

export type DayLogLabels = {
  today: string;
  /** `Add entry on Tuesday, November 10, 2026` */
  addEntry: (day: DayLogDay) => string;
  /** `8 h target`-style read-out for the day bar. */
  progress: (day: DayLogDay) => string;
  edit: (entry: DayLogEntry) => string;
  delete: (entry: DayLogEntry) => string;
  continue: (entry: DayLogEntry) => string;
  more: (entry: DayLogEntry) => string;
  locked: string;
  /** `Week closed — ask an admin to reopen it` */
  closed?: string;
  adminModified: string;
  /** The mark on a row the client is not billed for — `Not billable`. */
  notBillable: string;
  /** The row menu, by what choosing it does. */
  markBillable: string;
  markNotBillable: string;
  onLeave: string;
  /** `public holiday: Christmas Day` — appended to the day's accessible name. */
  holiday: (name: string) => string;
  nothingLogged: string;
  nothingLoggedWorkday: string;
  nothingLoggedToday: string;
  now: string;
  stopTimer: string;
  running: string;
  loadEarlier: string;
  loadingEarlier: string;
  empty: string;
};

export type DayLogProps = {
  weeks: readonly DayLogWeek[];
  /** Shown as the first row of today, when today is in the log. */
  runningTimer?: DayLogRunningTimer | null;
  capacityMinutes: number;
  locale: string;
  durationDisplayFormat: DurationDisplayFormat;
  labels: DayLogLabels;
  /** Above the first week: the composer, the declared-projects line. */
  header?: ReactNode;
  disabled?: boolean;
  /** Earlier weeks exist; the end of the log offers them and loads them when scrolled into view. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onAddEntry: (day: DayLogDay) => void;
  onEditEntry: (entry: DayLogEntry) => void;
  /**
   * Makes writable rows draggable onto another open day. A pointer shortcut only: the edit dialog's
   * date field does the same by keyboard and touch.
   */
  onMoveEntry?: (entry: DayLogEntry, day: DayLogDay) => void;
  onDeleteEntry: (entry: DayLogEntry) => void;
  onContinueEntry: (entry: DayLogEntry) => void;
  /** Adds the billable switch to a writable row's menu. */
  onSetEntryBillable?: (entry: DayLogEntry, billable: boolean) => void;
  onStopTimer: () => void;
};
