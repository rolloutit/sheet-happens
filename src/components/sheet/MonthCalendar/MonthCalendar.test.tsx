import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import hu from "@/messages/hu.json";
import { MonthCalendar } from ".";
import {
  currentMonth,
  emptyMonth,
  holidayMonth,
  previousMonth,
  workedHolidayMonth,
} from "./MonthCalendar.fixtures";
import { buildListWeeks, isNothingLogged } from "./MonthCalendar.model";
import type { MonthCalendarData, MonthCalendarDay } from "./MonthCalendar.types";

function wrap(children: ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      {children}
    </NextIntlClientProvider>
  );
}

function withEntries(calendar: MonthCalendarData, isoDate: string, count: number) {
  return {
    ...calendar,
    weeks: calendar.weeks.map((week) => ({
      ...week,
      totalMinutes: week.days.some((day) => day.isoDate === isoDate)
        ? week.totalMinutes + count * 60
        : week.totalMinutes,
      days: week.days.map((day) =>
        day.isoDate === isoDate
          ? {
              ...day,
              totalMinutes: count * 60,
              entries: Array.from({ length: count }, (_, index) => ({
                id: `e${index}`,
                description: `Task ${index + 1}`,
                projectId: "atlas",
                projectName: "Atlas Platform",
                projectColor: "#37e3de",
                durationMinutes: 60,
                startTime: null,
              })),
            }
          : day,
      ),
    })),
  };
}

const NATIONAL_DAY = { localName: "Nemzeti ünnep", name: "1956 Revolution Memorial Day" };

function pastWorkday(overrides: Partial<MonthCalendarDay> = {}): MonthCalendarDay {
  return {
    isoDate: "2026-10-23",
    inMonth: true,
    isToday: false,
    isFuture: false,
    isWeekend: false,
    locked: false,
    onLeave: false,
    holiday: null,
    totalMinutes: 0,
    entries: [],
    ...overrides,
  };
}

function findDay(calendar: MonthCalendarData, isoDate: string) {
  return calendar.weeks.flatMap((week) => week.days).find((day) => day.isoDate === isoDate)!;
}

describe("isNothingLogged", () => {
  it("flags an empty past workday", () => {
    expect(isNothingLogged(pastWorkday())).toBe(true);
  });

  it("does not flag an empty past public holiday", () => {
    expect(isNothingLogged(pastWorkday({ holiday: NATIONAL_DAY }))).toBe(false);
  });

  it("leaves weekends, leave, today and future days unflagged as before", () => {
    expect(isNothingLogged(pastWorkday({ isWeekend: true }))).toBe(false);
    expect(isNothingLogged(pastWorkday({ onLeave: true }))).toBe(false);
    expect(isNothingLogged(pastWorkday({ isToday: true }))).toBe(false);
    expect(isNothingLogged(pastWorkday({ isFuture: true }))).toBe(false);
  });
});

describe("buildListWeeks", () => {
  it("keeps an empty weekday holiday in the phone list, unflagged", () => {
    const days = buildListWeeks([workedHolidayMonth]).flatMap((week) => week.days);
    const christmas = days.find((day) => day.isoDate === "2026-12-25");

    expect(christmas?.holiday?.name).toBe("Christmas Day");
    expect(christmas && isNothingLogged(christmas)).toBe(false);
    // An empty Saturday holiday is still an empty weekend day, so it stays out.
    expect(days.some((day) => day.isoDate === "2026-12-26")).toBe(false);
  });
});

describe("MonthCalendar grid", () => {
  it("names each day uniquely and reports a click on it", async () => {
    const onSelectDay = vi.fn();
    const calendar = withEntries(emptyMonth, "2026-11-04", 2);
    render(
      wrap(
        <MonthCalendar
          calendar={calendar}
          layout="grid"
          locale="en"
          durationDisplayFormat="DECIMAL_HOURS"
          onSelectDay={onSelectDay}
        />,
      ),
    );

    await userEvent.click(screen.getByRole("button", { name: "Wednesday, November 4, 2 hours" }));
    expect(onSelectDay).toHaveBeenCalledWith("2026-11-04");

    const names = screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(names).toHaveLength(42);
    expect(new Set(names).size).toBe(42);
    expect(
      screen.getByRole("button", { name: "Monday, November 2, nothing logged" }),
    ).toBeVisible();
  });

  it("folds entries past three into '+N more', which opens the day", async () => {
    const onSelectDay = vi.fn();
    render(
      wrap(
        <MonthCalendar
          calendar={withEntries(emptyMonth, "2026-11-05", 5)}
          layout="grid"
          locale="en"
          durationDisplayFormat="DECIMAL_HOURS"
          onSelectDay={onSelectDay}
        />,
      ),
    );

    const cell = screen.getByRole("button", { name: "Thursday, November 5, 5 hours" });
    expect(within(cell).getByText("Task 3")).toBeInTheDocument();
    expect(within(cell).queryByText("Task 4")).not.toBeInTheDocument();

    await userEvent.click(within(cell).getByText("+2 more"));
    expect(onSelectDay).toHaveBeenCalledWith("2026-11-05");
  });

  it("labels each week with its number and total", () => {
    render(
      wrap(
        <MonthCalendar
          calendar={withEntries(emptyMonth, "2026-11-10", 3)}
          layout="grid"
          locale="en"
          durationDisplayFormat="DECIMAL_HOURS"
          onSelectDay={() => {}}
        />,
      ),
    );

    expect(screen.getByRole("group", { name: "Week 46, 3 h" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Week 47, –" })).toBeInTheDocument();
  });

  it("names an empty public holiday instead of flagging it, beside a real gap", () => {
    render(
      wrap(
        <MonthCalendar
          calendar={holidayMonth}
          layout="grid"
          locale="en"
          durationDisplayFormat="DECIMAL_HOURS"
          onSelectDay={() => {}}
        />,
      ),
    );

    const holiday = screen.getByRole("button", {
      name: "Friday, October 23, public holiday: 1956 Revolution Memorial Day",
    });
    expect(within(holiday).getByText("1956 Revolution Memorial Day")).toBeVisible();
    expect(within(holiday).queryByText("nothing logged")).toBeNull();

    const gap = screen.getByRole("button", { name: "Thursday, October 22, nothing logged" });
    expect(within(gap).getByText("nothing logged")).toBeVisible();

    // A neighbouring month's holiday is named to assistive technology only.
    const allSaints = screen.getByRole("button", {
      name: "Sunday, November 1, public holiday: All Saints Day",
    });
    expect(within(allSaints).queryByText("All Saints Day")).toBeNull();
  });

  it("names a worked holiday with its hours, and lets it be opened", async () => {
    const onSelectDay = vi.fn();
    render(
      wrap(
        <MonthCalendar
          calendar={workedHolidayMonth}
          layout="grid"
          locale="en"
          durationDisplayFormat="DECIMAL_HOURS"
          onSelectDay={onSelectDay}
        />,
      ),
    );

    const hours = findDay(workedHolidayMonth, "2026-12-24").totalMinutes / 60;
    expect(hours).toBeGreaterThan(0);
    const christmasEve = screen.getByRole("button", {
      name: `Thursday, December 24, public holiday: Christmas Eve, ${hours} hours`,
    });

    await userEvent.click(christmasEve);
    expect(onSelectDay).toHaveBeenCalledWith("2026-12-24");
  });

  it("uses the Hungarian holiday name in Hungarian", () => {
    render(
      <NextIntlClientProvider locale="hu" messages={hu}>
        <MonthCalendar
          calendar={holidayMonth}
          layout="grid"
          locale="hu"
          durationDisplayFormat="DECIMAL_HOURS"
          onSelectDay={() => {}}
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByRole("button", { name: /, ünnepnap: Nemzeti ünnep$/ })).toHaveTextContent(
      "Nemzeti ünnep",
    );
  });
});

describe("MonthCalendar list", () => {
  it("tags a holiday row with its name and does not flag it", () => {
    render(
      wrap(
        <MonthCalendar
          calendar={workedHolidayMonth}
          layout="list"
          locale="en"
          durationDisplayFormat="DECIMAL_HOURS"
          onSelectDay={() => {}}
          hasMore={false}
        />,
      ),
    );

    const christmas = screen.getByRole("button", {
      name: "Friday, December 25, public holiday: Christmas Day",
    });
    expect(within(christmas).getByText("Christmas Day")).toBeVisible();
    expect(within(christmas).queryByText("nothing logged")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Wednesday, December 23, nothing logged" }),
    ).toBeVisible();
  });

  it("lists weeks and days newest first, without future or empty weekend days", () => {
    render(
      wrap(
        <MonthCalendar
          calendar={currentMonth}
          earlierCalendars={[previousMonth]}
          layout="list"
          locale="en"
          durationDisplayFormat="DECIMAL_HOURS"
          onSelectDay={() => {}}
        />,
      ),
    );

    const weeks = screen.getAllByRole("region").filter((node) => node.tagName === "SECTION");
    const weekNames = weeks.map((week) => week.getAttribute("aria-label")?.split(",")[0]);
    expect(weekNames.slice(0, 3)).toEqual(["Week 46", "Week 45", "Week 44"]);
    // W44 straddles both months and appears once.
    expect(weekNames.filter((name) => name === "Week 44")).toHaveLength(1);

    const days = within(weeks[0]!)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")?.split(",")[0]);
    expect(days).toEqual(["Tuesday", "Monday"]);
    expect(screen.queryByRole("button", { name: /November 11/ })).not.toBeInTheDocument();
  });

  it("shows a skeleton while earlier weeks load", () => {
    render(
      wrap(
        <MonthCalendar
          calendar={currentMonth}
          layout="list"
          locale="en"
          durationDisplayFormat="DECIMAL_HOURS"
          onSelectDay={() => {}}
          onReachEnd={() => {}}
          loadingMore
        />,
      ),
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading earlier weeks…");
  });
});
