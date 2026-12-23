import { DAILY_SOFT_WARNING_MINUTES } from "./time-entry-limits";
import {
  presetWeeklyMinutes,
  schedulePeriodOn,
  scheduleSlotOn,
  weekdayIndex,
  type SchedulePeriod,
  type TransferredDay,
} from "./work-schedules";

const WORKDAYS_PER_WEEK = 5;

/**
 * The minutes someone is expected to log on a day. An employee's work schedule decides, so a
 * 20-hour week is 4 hours a day and a 32-hour week has no Friday; everyone else has 8 hours on
 * weekdays. A weekly target set by an admin is spread over the same days, in the same proportions.
 * A day off (holiday, transferred day off, full-day leave) has none, a half day of leave half.
 */
export function dailyTargetMinutes(input: {
  date: string;
  /** Empty for someone without a work schedule. */
  schedule: readonly SchedulePeriod[];
  weeklyTargetMinutes: number | null;
  /** The day off of a pair arrives as `dayOff`; its Saturday counts as a weekday here. */
  transferredDays?: readonly TransferredDay[];
  dayOff: boolean;
  halfLeave: boolean;
}) {
  if (input.dayOff) return 0;

  const period = schedulePeriodOn(input.schedule, input.date);
  let minutes: number;
  if (period) {
    const slot = scheduleSlotOn(input.schedule, input.date);
    minutes = slot ? slot.end - slot.start : 0;
    if (input.weeklyTargetMinutes !== null) {
      minutes *= input.weeklyTargetMinutes / presetWeeklyMinutes(period.preset);
    }
  } else if (
    weekdayIndex(input.date) < WORKDAYS_PER_WEEK ||
    input.transferredDays?.some(({ workedDate }) => workedDate === input.date)
  ) {
    minutes =
      input.weeklyTargetMinutes === null
        ? DAILY_SOFT_WARNING_MINUTES
        : input.weeklyTargetMinutes / WORKDAYS_PER_WEEK;
  } else {
    minutes = 0;
  }

  return Math.round(input.halfLeave ? minutes / 2 : minutes);
}
