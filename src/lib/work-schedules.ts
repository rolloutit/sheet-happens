/**
 * Contracted weekly working patterns for employees, on `YYYY-MM-DD` date values.
 *
 * Client-safe on purpose: the leave form counts workdays with the same schedule the server checks
 * against. A schedule is one of four presets; the slots live here, not in the database, so every
 * consumer works with four known shapes. A fifth pattern is a code change and an enum value.
 *
 * Schedule periods are inclusive on both ends (`validTo` is the last employed day) and are also
 * the employment record: a date no period covers is a date the person is not employed.
 */

export const WORK_SCHEDULE_PRESETS = ["FULL_40", "PART_32", "PART_30", "PART_20"] as const;

export type WorkSchedulePresetValue = (typeof WORK_SCHEDULE_PRESETS)[number];

/** Minutes from midnight; the end is exclusive, so 9:00–17:00 is `{ start: 540, end: 1020 }`. */
export type ScheduleSlot = { start: number; end: number };

export type SchedulePeriod = {
  preset: WorkSchedulePresetValue;
  validFrom: string;
  validTo: string | null;
  /** The company's transferred workdays, the same on every period. Absent when there are none. */
  transferredDays?: readonly TransferredDay[];
};

/** A weekend day worked (`workedDate`) in exchange for a weekday off (`restDate`). */
export type TransferredDay = { workedDate: string; restDate: string };

const NINE = 9 * 60;
const nineToFive: ScheduleSlot = { start: NINE, end: 17 * 60 };
const nineToThree: ScheduleSlot = { start: NINE, end: 15 * 60 };
const nineToOne: ScheduleSlot = { start: NINE, end: 13 * 60 };

/** Index 0 is Monday, 6 is Sunday. */
const PRESET_WEEKS: Record<WorkSchedulePresetValue, ReadonlyArray<ScheduleSlot | null>> = {
  FULL_40: [nineToFive, nineToFive, nineToFive, nineToFive, nineToFive, null, null],
  PART_32: [nineToFive, nineToFive, nineToFive, nineToFive, null, null, null],
  PART_30: [nineToFive, nineToFive, nineToFive, nineToThree, null, null, null],
  PART_20: [nineToOne, nineToOne, nineToOne, nineToOne, nineToOne, null, null],
};

export function isWorkSchedulePreset(value: unknown): value is WorkSchedulePresetValue {
  return typeof value === "string" && (WORK_SCHEDULE_PRESETS as readonly string[]).includes(value);
}

/** Monday = 0 … Sunday = 6 for a date value. */
export function weekdayIndex(date: string) {
  return (new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7;
}

/** The preset's slot on a weekday (Monday = 0), or `null` when the day is off. */
export function presetSlot(preset: WorkSchedulePresetValue, weekday: number) {
  return PRESET_WEEKS[preset][weekday] ?? null;
}

export function presetWeeklyMinutes(preset: WorkSchedulePresetValue) {
  return PRESET_WEEKS[preset].reduce((sum, slot) => sum + (slot ? slot.end - slot.start : 0), 0);
}

/** The period covering a date, or `null` when the person is not employed that day. */
export function schedulePeriodOn(periods: readonly SchedulePeriod[], date: string) {
  return (
    periods.find(
      (period) => period.validFrom <= date && (period.validTo === null || period.validTo >= date),
    ) ?? null
  );
}

export function isEmployedOn(periods: readonly SchedulePeriod[], date: string) {
  return schedulePeriodOn(periods, date) !== null;
}

/**
 * The working slot on a date, or `null` when not employed or the schedule has the day off. A
 * transferred workday has the hours of the weekday it stands in for, and that weekday has none; so
 * someone who never works Fridays does not work the Saturday that replaces one either.
 */
export function scheduleSlotOn(periods: readonly SchedulePeriod[], date: string) {
  const period = schedulePeriodOn(periods, date);
  if (!period) return null;
  if (period.transferredDays?.some(({ restDate }) => restDate === date)) return null;
  const standsInFor = period.transferredDays?.find(({ workedDate }) => workedDate === date);
  return presetSlot(period.preset, weekdayIndex(standsInFor?.restDate ?? date));
}

/**
 * What is still worked on a half-day leave: a morning off leaves the second half of the slot, an
 * afternoon off the first. On a 9–17 day that is 13–17 or 9–13; on a 9–15 day 12–15 or 9–12.
 */
export function remainingHalfSlot(slot: ScheduleSlot, leavePart: "MORNING" | "AFTERNOON") {
  const middle = slot.start + (slot.end - slot.start) / 2;
  return leavePart === "MORNING"
    ? { start: middle, end: slot.end }
    : { start: slot.start, end: middle };
}

/** Whether two inclusive periods share at least one date. */
export function periodsOverlap(
  a: { validFrom: string; validTo: string | null },
  b: { validFrom: string; validTo: string | null },
) {
  const aEnd = a.validTo ?? "9999-12-31";
  const bEnd = b.validTo ?? "9999-12-31";
  return a.validFrom <= bEnd && b.validFrom <= aEnd;
}

/** `09:00` for minutes from midnight. */
export function formatSlotTime(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return `${String(hours).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}
