import { clampDateValue, monthValueToDateValue, todayDateValue } from "@/src/lib/date-values";
import { formatMonthName } from "@/src/lib/formatting";
import { Select } from "../Select";
import type { CalendarLabels } from "./Calendar.types";

/** How far the list reaches when no bound says otherwise: a lifetime back, a contract ahead. */
const yearsBack = 100;
const yearsAhead = 10;

const yearOf = (value: string) => Number.parseInt(value.slice(0, 4), 10);

/** The year and month selects of `navigation="years"`. Months are `YYYY-MM`. */
export function CalendarYearNavigation({
  month,
  onMonthChange,
  locale,
  min,
  max,
  labels,
}: {
  month: string;
  onMonthChange: (month: string) => void;
  locale: string;
  min?: string;
  max?: string;
  labels?: CalendarLabels;
}) {
  const [year = "", monthNumber = ""] = month.split("-");
  const firstMonth = min?.slice(0, 7);
  const lastMonth = max?.slice(0, 7);
  const thisYear = yearOf(todayDateValue());
  // The year on screen is always in the list, however far the arrows went.
  const firstYear = Math.min(min ? yearOf(min) : thisYear - yearsBack, yearOf(year));
  const lastYear = Math.max(max ? yearOf(max) : thisYear + yearsAhead, yearOf(year));

  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => {
    const value = String(lastYear - index);
    return { value, label: value };
  });
  const months = Array.from({ length: 12 }, (_, index) => {
    const value = String(index + 1).padStart(2, "0");
    const own = `${year}-${value}`;
    return {
      value,
      label: formatMonthName(monthValueToDateValue(own), locale, { style: "long" }),
      disabled: clampDateValue(own, firstMonth, lastMonth) !== own,
    };
  });

  return (
    <div className="grid w-[17.5rem] grid-cols-2 gap-2">
      <Select
        label={labels?.year ?? "Year"}
        labels={labels?.yearSearch}
        searchable
        options={years}
        value={year}
        onValueChange={(next) =>
          onMonthChange(clampDateValue(`${next}-${monthNumber}`, firstMonth, lastMonth))
        }
      />
      <Select
        label={labels?.month ?? "Month"}
        searchable={false}
        options={months}
        value={monthNumber}
        onValueChange={(next) => onMonthChange(`${year}-${next}`)}
      />
    </div>
  );
}
