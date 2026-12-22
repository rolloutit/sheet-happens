import { createHash } from "node:crypto";

import {
  remainingHalfSlot,
  scheduleSlotOn,
  schedulePeriodOn,
  type SchedulePeriod,
  type ScheduleSlot,
} from "@/src/lib/work-schedules";

/**
 * The attendance record ("munkaidő-nyilvántartás") of one month, as a canonical model: what each
 * employee's day is, in minutes and kinds, with no labels. The preview, the xlsx and the
 * change-since-last-look diff all read this, so the one rule list below is the only place a day is
 * decided. See docs/leave-allowance-timesheet-export.md §5.
 */

export type AttendanceLeaveKind = "vacation" | "sick";

export type AttendanceCell =
  /** Not employed that day. */
  | { kind: "none" }
  | { kind: "weekend" }
  | { kind: "holiday" }
  /** Employed, but the schedule has no hours that weekday (a 32-hour week's Friday). */
  | { kind: "off" }
  /** `edited` when an admin corrected the hours of the day (an {@link AttendanceOverrideInput}). */
  | { kind: "work"; start: number; end: number; minutes: number; edited?: true }
  | { kind: "leave"; leave: AttendanceLeaveKind }
  /** One half on leave; `start`/`end` are the half that was worked. */
  | {
      kind: "halfLeave";
      leave: AttendanceLeaveKind;
      part: "MORNING" | "AFTERNOON";
      start: number;
      end: number;
      minutes: number;
      edited?: true;
    }
  /** A morning and an afternoon leave on the same day. */
  | { kind: "twoHalves"; morning: AttendanceLeaveKind; afternoon: AttendanceLeaveKind };

export type AttendanceDay = {
  date: string;
  /** Monday = 0 … Sunday = 6. */
  weekday: number;
  weekend: boolean;
  holiday: boolean;
};

export type AttendanceTotals = {
  minutes: number;
  vacationHalfDays: number;
  sickHalfDays: number;
};

export type AttendanceMemberColumn = {
  memberId: string;
  firstName: string;
  lastName: string;
  cells: AttendanceCell[];
  totals: AttendanceTotals;
};

export type AttendanceMonth = {
  year: number;
  month: number;
  days: AttendanceDay[];
  members: AttendanceMemberColumn[];
};

export type AttendanceMemberInput = { id: string; firstName: string; lastName: string };

export type AttendanceLeaveInput = {
  memberId: string;
  type: "VACATION" | "SICK";
  startDate: string;
  endDate: string;
  dayPart: "FULL" | "MORNING" | "AFTERNOON";
};

/**
 * An admin's correction of the hours worked on one day. `edited` is only ever set, never `false`,
 * so the cells of a month nobody corrected serialize exactly as before and its stored snapshots keep
 * their hash.
 */
export type AttendanceOverrideInput = {
  memberId: string;
  date: string;
  start: number;
  end: number;
};

export type BuildAttendanceMonthInput = {
  year: number;
  /** 1–12. */
  month: number;
  members: readonly AttendanceMemberInput[];
  schedules: ReadonlyMap<string, readonly SchedulePeriod[]>;
  holidays: ReadonlySet<string>;
  /** Live leave only; deleted leave is the caller's to leave out. */
  leaves: readonly AttendanceLeaveInput[];
  overrides?: readonly AttendanceOverrideInput[];
};

const collator = new Intl.Collator("hu", { sensitivity: "base" });

export function monthDates(year: number, month: number) {
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: days }, (_, index) => {
    const day = String(index + 1).padStart(2, "0");
    return `${year}-${String(month).padStart(2, "0")}-${day}`;
  });
}

export function buildAttendanceMonth(input: BuildAttendanceMonthInput): AttendanceMonth {
  const dates = monthDates(input.year, input.month);
  const days: AttendanceDay[] = dates.map((date) => {
    const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    return { date, weekday, weekend: weekday >= 5, holiday: input.holidays.has(date) };
  });

  const leavesByMember = new Map<string, AttendanceLeaveInput[]>();
  for (const leave of input.leaves) {
    const list = leavesByMember.get(leave.memberId) ?? [];
    list.push(leave);
    leavesByMember.set(leave.memberId, list);
  }

  const overrides = new Map<string, AttendanceOverrideInput>();
  for (const override of input.overrides ?? []) {
    overrides.set(`${override.memberId}:${override.date}`, override);
  }

  const members: AttendanceMemberColumn[] = [];
  for (const member of input.members) {
    const periods = input.schedules.get(member.id) ?? [];
    if (!dates.some((date) => schedulePeriodOn(periods, date))) continue;

    const leaves = leavesByMember.get(member.id) ?? [];
    const cells = days.map((day) =>
      cellFor(day, periods, leaves, overrides.get(`${member.id}:${day.date}`)),
    );
    members.push({
      memberId: member.id,
      firstName: member.firstName,
      lastName: member.lastName,
      cells,
      totals: totalsOf(cells),
    });
  }

  members.sort(
    (left, right) =>
      collator.compare(left.lastName, right.lastName) ||
      collator.compare(left.firstName, right.firstName) ||
      left.memberId.localeCompare(right.memberId),
  );

  return { year: input.year, month: input.month, days, members };
}

function cellFor(
  day: AttendanceDay,
  periods: readonly SchedulePeriod[],
  leaves: readonly AttendanceLeaveInput[],
  override: AttendanceOverrideInput | undefined,
): AttendanceCell {
  // 1: not employed that day; a stray correction cannot make them so.
  if (!schedulePeriodOn(periods, day.date)) return { kind: "none" };

  // Leave only takes the days the schedule works: a vacation over a weekend leaves the weekend free.
  const slot = day.weekend || day.holiday ? null : scheduleSlotOn(periods, day.date);
  const covering = slot ? leavesOn(leaves, day.date) : [];

  // 1a: an admin's correction is the hours worked that day — on a weekend, a holiday or a day the
  // schedule leaves free too. A full-day leave or two half leaves still win, so leave recorded
  // after the correction is never hidden by it; on a half-leave day it is the half that was worked,
  // and one that runs into the half on leave gives way to the schedule's other half.
  if (override) {
    const corrected = correctedCell(override, covering, slot);
    if (corrected) return corrected;
  }

  // 2–4: the day is not a working day for this person.
  if (day.weekend) return { kind: "weekend" };
  if (day.holiday) return { kind: "holiday" };
  if (!slot) return { kind: "off" };

  // 5–6: a full-day leave.
  const full = covering.find((leave) => leave.dayPart === "FULL");
  if (full) return { kind: "leave", leave: kindOf(full) };

  // 7: a morning and an afternoon on the same day.
  const morning = covering.find((leave) => leave.dayPart === "MORNING");
  const afternoon = covering.find((leave) => leave.dayPart === "AFTERNOON");
  if (morning && afternoon) {
    return { kind: "twoHalves", morning: kindOf(morning), afternoon: kindOf(afternoon) };
  }

  // 8: one half on leave, the other half worked.
  const half = morning ?? afternoon;
  if (half) {
    const part = half.dayPart === "MORNING" ? "MORNING" : "AFTERNOON";
    const worked = remainingHalfSlot(slot, part);
    return {
      kind: "halfLeave",
      leave: kindOf(half),
      part,
      start: worked.start,
      end: worked.end,
      minutes: worked.end - worked.start,
    };
  }

  // 9: the schedule.
  return { kind: "work", start: slot.start, end: slot.end, minutes: slot.end - slot.start };
}

function leavesOn(leaves: readonly AttendanceLeaveInput[], date: string) {
  return leaves.filter((leave) => leave.startDate <= date && date <= leave.endDate);
}

/** The part of the slot a half-day leave takes: the first half for a morning, else the second. */
function leaveHalfOf(slot: ScheduleSlot, part: "MORNING" | "AFTERNOON") {
  const worked = remainingHalfSlot(slot, part);
  return part === "MORNING"
    ? { start: slot.start, end: worked.start }
    : { start: worked.end, end: slot.end };
}

/**
 * Why a correction cannot stand on a day, or null when it can: a full-day leave (or a morning and
 * an afternoon) takes the whole day, and on a half-leave day the hours must stay out of the half
 * on leave. Leave only counts on a day the schedule works, so a weekend inside a vacation is free.
 * The record and the write path share this, so a correction the record would drop is never stored.
 */
export function correctionConflict(input: {
  date: string;
  periods: readonly SchedulePeriod[];
  holiday: boolean;
  leaves: readonly AttendanceLeaveInput[];
  start: number;
  end: number;
}): "LEAVE_DAY" | "LEAVE_HALF" | null {
  const weekday = (new Date(`${input.date}T00:00:00Z`).getUTCDay() + 6) % 7;
  const slot = weekday >= 5 || input.holiday ? null : scheduleSlotOn(input.periods, input.date);
  if (!slot) return null;
  const covering = leavesOn(input.leaves, input.date);
  const verdict = correctedCell(
    { memberId: "", date: input.date, start: input.start, end: input.end },
    covering,
    slot,
  );
  if (verdict) return null;
  return covering.some((leave) => leave.dayPart === "FULL") ||
    (covering.some((leave) => leave.dayPart === "MORNING") &&
      covering.some((leave) => leave.dayPart === "AFTERNOON"))
    ? "LEAVE_DAY"
    : "LEAVE_HALF";
}

function correctedCell(
  override: AttendanceOverrideInput,
  covering: readonly AttendanceLeaveInput[],
  slot: ScheduleSlot | null,
): AttendanceCell | null {
  if (covering.some((leave) => leave.dayPart === "FULL")) return null;
  const morning = covering.find((leave) => leave.dayPart === "MORNING");
  const afternoon = covering.find((leave) => leave.dayPart === "AFTERNOON");
  if (morning && afternoon) return null;

  const hours = {
    start: override.start,
    end: override.end,
    minutes: override.end - override.start,
    edited: true as const,
  };
  const half = morning ?? afternoon;
  if (!half) return { kind: "work", ...hours };

  // Leave only covers days with a slot (see cellFor), so a half leave here always has one.
  const part = half.dayPart === "MORNING" ? "MORNING" : "AFTERNOON";
  const onLeave = leaveHalfOf(slot!, part);
  if (override.start < onLeave.end && onLeave.start < override.end) return null;
  return { kind: "halfLeave", leave: kindOf(half), part, ...hours };
}

function kindOf(leave: AttendanceLeaveInput): AttendanceLeaveKind {
  return leave.type === "SICK" ? "sick" : "vacation";
}

function totalsOf(cells: readonly AttendanceCell[]): AttendanceTotals {
  const totals: AttendanceTotals = { minutes: 0, vacationHalfDays: 0, sickHalfDays: 0 };
  const add = (kind: AttendanceLeaveKind, halves: number) => {
    if (kind === "sick") totals.sickHalfDays += halves;
    else totals.vacationHalfDays += halves;
  };

  for (const cell of cells) {
    if (cell.kind === "work") totals.minutes += cell.minutes;
    if (cell.kind === "leave") add(cell.leave, 2);
    if (cell.kind === "halfLeave") {
      totals.minutes += cell.minutes;
      add(cell.leave, 1);
    }
    if (cell.kind === "twoHalves") {
      add(cell.morning, 1);
      add(cell.afternoon, 1);
    }
  }

  return totals;
}

/**
 * What a month's record depends on, without names: the snapshot hash and the diff compare this,
 * so renaming someone does not count as a change to the record.
 */
export function attendanceFingerprint(month: AttendanceMonth) {
  return {
    year: month.year,
    month: month.month,
    holidays: month.days.filter((day) => day.holiday).map((day) => day.date),
    members: month.members.map((member) => ({ memberId: member.memberId, cells: member.cells })),
  };
}

export function hashAttendanceMonth(month: AttendanceMonth) {
  return createHash("sha256")
    .update(canonicalJson(attendanceFingerprint(month)))
    .digest("hex");
}

export type AttendanceChange =
  | { type: "memberAdded"; memberId: string; name: string }
  | { type: "memberRemoved"; memberId: string; name: string }
  | {
      type: "cell";
      memberId: string;
      name: string;
      date: string;
      before: AttendanceCell;
      after: AttendanceCell;
    };

/** Cell-by-cell differences between an acknowledged month and the live one. */
export function diffAttendanceMonths(
  before: AttendanceMonth,
  after: AttendanceMonth,
): AttendanceChange[] {
  const changes: AttendanceChange[] = [];
  const beforeById = new Map(before.members.map((member) => [member.memberId, member]));
  const afterIds = new Set(after.members.map((member) => member.memberId));

  for (const member of after.members) {
    const name = memberName(member);
    const previous = beforeById.get(member.memberId);
    if (!previous) {
      changes.push({ type: "memberAdded", memberId: member.memberId, name });
      continue;
    }
    member.cells.forEach((cell, index) => {
      const old = previous.cells[index] ?? { kind: "none" };
      if (canonicalJson(old) !== canonicalJson(cell)) {
        changes.push({
          type: "cell",
          memberId: member.memberId,
          name,
          date: after.days[index]!.date,
          before: old,
          after: cell,
        });
      }
    });
  }

  for (const member of before.members) {
    if (!afterIds.has(member.memberId)) {
      changes.push({ type: "memberRemoved", memberId: member.memberId, name: memberName(member) });
    }
  }

  return changes;
}

/**
 * JSON with object keys sorted. The acknowledged month comes back from a `jsonb` column, and
 * Postgres stores jsonb keys in its own order, so a plain `JSON.stringify` would report every cell
 * of a stored month as changed.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Hungarian order: family name first. */
export function memberName(member: { firstName: string; lastName: string }) {
  return `${member.lastName} ${member.firstName}`.trim();
}
