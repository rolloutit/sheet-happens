import type { ComboboxLabels } from "../Combobox";

export type CalendarLabels = {
  /** Accessible name of the previous-month button. Defaults to `"Previous month"`. */
  previousMonth?: string;
  /** Accessible name of the next-month button. Defaults to `"Next month"`. */
  nextMonth?: string;
  /** Accessible name of the month grid. Defaults to `"Calendar"`. */
  monthGrid?: string;
  /** Accessible name of the year select under `navigation="years"`. Defaults to `"Year"`. */
  year?: string;
  /** Accessible name of the month select under `navigation="years"`. Defaults to `"Month"`. */
  month?: string;
  /** Strings of the year select's search field. */
  yearSearch?: ComboboxLabels;
};

/**
 * How far a click moves. `"months"` (the default) steps with the arrows. `"years"` adds a year
 * and a month select above the grid, for dates that can be decades away, such as a birth date.
 */
export type CalendarNavigation = "months" | "years";

export type CalendarRangeValue = {
  from?: string;
  to?: string;
};

type CalendarBaseProps = {
  /** BCP-47 tag driving every `Intl` formatter in the grid. Pass `useLocale()`. */
  locale: string;
  /** Inclusive bounds as `YYYY-MM-DD`. Days outside them render disabled. */
  min?: string;
  max?: string;
  /** Receives a `YYYY-MM-DD` value, never a `Date`. */
  disabledDates?: (value: string) => boolean;
  numberOfMonths?: number;
  labels?: CalendarLabels;
  className?: string;
  autoFocus?: boolean;
};

export type CalendarSingleProps = CalendarBaseProps & {
  mode?: "single";
  /** `YYYY-MM-DD`. */
  value?: string;
  onValueChange?: (value: string | undefined) => void;
  navigation?: CalendarNavigation;
};

export type CalendarRangeProps = CalendarBaseProps & {
  mode: "range";
  value?: CalendarRangeValue;
  onValueChange?: (value: CalendarRangeValue) => void;
};

export type CalendarProps = CalendarSingleProps | CalendarRangeProps;
