import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn } from "storybook/test";

import { MonthCalendar } from ".";
import {
  buildFixtureCalendar,
  currentMonth,
  emptyMonth,
  holidayMonth,
  longTextMonth,
  previousMonth,
  septemberMonth,
  sundayStartMonth,
  workedHolidayMonth,
} from "./MonthCalendar.fixtures";

/** November 2026 seen on the 10th: six rows, the 2nd left blank, October locked. */
const meta = {
  title: "Sheet/MonthCalendar",
  component: MonthCalendar,
  args: {
    calendar: currentMonth,
    locale: "en",
    durationDisplayFormat: "DECIMAL_HOURS",
    layout: "grid",
    onSelectDay: fn(),
  },
} satisfies Meta<typeof MonthCalendar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const CurrentMonth: Story = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Tuesday, November 3,/ }));
    await expect(args.onSelectDay).toHaveBeenCalledWith("2026-11-03");
  },
};

export const CurrentMonthLight: Story = {
  globals: { theme: "light" },
};

/** A past month, all days filled in, with a leave pair and a lock. */
export const TypicalMonth: Story = {
  args: { calendar: previousMonth },
};

/** March 2026 starts on a Sunday, so the grid needs six rows. */
export const StartsOnSunday: Story = {
  args: { calendar: sundayStartMonth },
};

/** Nothing logged at all: every past workday points at the gap. */
export const EmptyMonth: Story = {
  args: { calendar: emptyMonth },
};

export const LongText: Story = {
  args: { calendar: longTextMonth },
};

export const LongTextLight: Story = {
  args: { calendar: longTextMonth },
  globals: { theme: "light" },
};

export const Hungarian: Story = {
  args: { locale: "hu" },
  globals: { locale: "hu" },
};

export const HoursAndMinutes: Story = {
  args: { durationDisplayFormat: "HOURS_MINUTES" },
};

/** The phone list: newest week first, future and empty weekend days left out. */
export const Phone: Story = {
  args: {
    layout: "list",
    earlierCalendars: [previousMonth],
    onReachEnd: fn(),
  },
  parameters: { viewport: { defaultViewport: "mobile1" } },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Monday, November 9,/ }));
    await expect(args.onSelectDay).toHaveBeenCalledWith("2026-11-09");
  },
};

export const PhoneLight: Story = {
  ...Phone,
  globals: { theme: "light" },
};

export const PhoneHungarianLongText: Story = {
  args: {
    layout: "list",
    calendar: longTextMonth,
    locale: "hu",
  },
  globals: { locale: "hu" },
  parameters: { viewport: { defaultViewport: "mobile1" } },
};

/** Earlier weeks on their way in, under the sentinel. */
export const PhoneLoadingMore: Story = {
  args: {
    layout: "list",
    earlierCalendars: [previousMonth, septemberMonth],
    onReachEnd: fn(),
    loadingMore: true,
  },
  parameters: { viewport: { defaultViewport: "mobile1" } },
};

/** A month whose days are all still ahead has nothing to list. */
export const PhoneEmpty: Story = {
  args: {
    layout: "list",
    calendar: buildFixtureCalendar({ monthStart: "2026-12-01", todayIso: "2026-11-10" }),
    hasMore: false,
  },
  parameters: { viewport: { defaultViewport: "mobile1" } },
};

/**
 * October 2026: the 23rd is a public holiday, washed rose and named, never "nothing logged"; the
 * forgotten 22nd beside it still is. All Saints' Day on the trailing Sunday belongs to November,
 * so it is named only to assistive technology.
 */
export const Holidays: Story = {
  args: { calendar: holidayMonth },
  play: async ({ args, canvas, userEvent }) => {
    const holiday = canvas.getByRole("button", {
      name: "Friday, October 23, public holiday: 1956 Revolution Memorial Day",
    });
    await expect(holiday).toHaveTextContent("1956 Revolution Memorial Day");
    await expect(holiday).not.toHaveTextContent("nothing logged");
    await expect(
      canvas.getByRole("button", { name: "Thursday, October 22, nothing logged" }),
    ).toBeVisible();

    // Display only: a holiday opens like any other day.
    await userEvent.click(holiday);
    await expect(args.onSelectDay).toHaveBeenCalledWith("2026-10-23");
  },
};

export const HolidaysLight: Story = {
  ...Holidays,
  globals: { theme: "light" },
};

/** Christmas 2026: Christmas Eve worked and still named, the two Christmas days off. */
export const WorkedHoliday: Story = {
  args: { calendar: workedHolidayMonth },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", {
        name: /^Thursday, December 24, public holiday: Christmas Eve, /,
      }),
    ).toHaveTextContent("Christmas Eve");
  },
};

export const HolidaysHungarian: Story = {
  args: { calendar: holidayMonth, locale: "hu" },
  globals: { locale: "hu" },
};

/** The phone list keeps an empty holiday, named in a rose tag, and does not flag it. */
export const PhoneHolidays: Story = {
  args: {
    layout: "list",
    calendar: workedHolidayMonth,
    hasMore: false,
  },
  parameters: { viewport: { defaultViewport: "mobile1" } },
  play: async ({ canvas }) => {
    const christmas = canvas.getByRole("button", {
      name: "Friday, December 25, public holiday: Christmas Day",
    });
    await expect(christmas).toHaveTextContent("Christmas Day");
    await expect(christmas).not.toHaveTextContent("nothing logged");
  },
};

export const PhoneHolidaysLight: Story = {
  ...PhoneHolidays,
  globals: { theme: "light" },
};
