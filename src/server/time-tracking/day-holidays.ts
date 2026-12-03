import type { HolidayNames } from "@/src/lib/holiday-names";
import { getPublicHolidaysInRange } from "@/src/server/leave/holidays";

/** A public holiday on a `/time` day: both names, the reader's language is picked on screen. */
export type DayHoliday = HolidayNames;

/**
 * The public holidays in `[from, to]` (`YYYY-MM-DD`, inclusive), by date. Display only: a holiday
 * is not a gap in the log, but it never closes a day to time entries.
 */
export async function loadHolidaysByDate(
  from: string,
  to: string,
): Promise<Map<string, DayHoliday>> {
  const holidays = await getPublicHolidaysInRange(from, to);

  return new Map(holidays.map(({ date, localName, name }) => [date, { localName, name }]));
}
