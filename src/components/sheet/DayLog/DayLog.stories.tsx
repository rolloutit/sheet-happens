import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { DayLog } from ".";
import {
  dayLogLabels,
  dayLogRunningTimer,
  dayLogWeeks,
  closedDayLogWeeks,
  holidayDayLogWeeks,
  lockedDayLogWeeks,
} from "./DayLog.fixtures";

/** The Days view of `/time`: the mockup's fortnight, newest first. */
const meta = {
  title: "Sheet/DayLog",
  component: DayLog,
  args: {
    weeks: dayLogWeeks,
    capacityMinutes: 480,
    locale: "en",
    durationDisplayFormat: "DECIMAL_HOURS",
    labels: dayLogLabels,
    hasMore: true,
    onLoadMore: fn(),
    onAddEntry: fn(),
    onEditEntry: fn(),
    onDeleteEntry: fn(),
    onContinueEntry: fn(),
    onStopTimer: fn(),
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-5xl rounded-[var(--radius-lg)] border border-border bg-card">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DayLog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Desktop: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Continue Sprint planning" }));
    await expect(args.onContinueEntry).toHaveBeenCalled();
  },
};

export const DesktopLight: Story = { globals: { theme: "light" } };

export const RunningTimer: Story = { args: { runningTimer: dayLogRunningTimer } };

/** A submitted month: no edit, no delete, no `+`; ▷ still starts a new timer today. */
export const Locked: Story = { args: { weeks: lockedDayLogWeeks } };

/**
 * A week the weekly lock has closed: no `+`, no edit, no delete, and the lock says the week is
 * closed rather than blaming a timesheet. ▷ still starts a new timer today.
 */
export const ClosedWeek: Story = {
  args: { weeks: closedDayLogWeeks, hasMore: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryAllByRole("button", { name: /^Add entry on/ })).toHaveLength(0);
    await expect(canvas.queryAllByRole("button", { name: /^Edit / })).toHaveLength(0);
    await expect(
      canvas.getAllByRole("img", { name: "Week closed — ask an admin to reopen it" }).length,
    ).toBeGreaterThan(0);
    await expect(
      canvas.queryAllByRole("img", { name: "Locked by a submitted timesheet" }),
    ).toHaveLength(0);
  },
};

export const ClosedWeekLight: Story = { ...ClosedWeek, globals: { theme: "light" } };

export const ClosedWeekPhone: Story = {
  ...ClosedWeek,
  parameters: { viewport: { defaultViewport: "mobile1" } },
};

export const LoadingEarlier: Story = { args: { loadingMore: true } };

export const Empty: Story = { args: { weeks: [], hasMore: false } };

/** Descriptions clamp to two lines; project names ellipsize; times stay on one line. */
export const Phone: Story = {
  args: { runningTimer: dayLogRunningTimer },
  parameters: { viewport: { defaultViewport: "mobile1" } },
};

export const PhoneLight: Story = { ...Phone, globals: { theme: "light" } };

export const Hungarian: Story = {
  args: { locale: "hu", runningTimer: dayLogRunningTimer },
  globals: { locale: "hu" },
};

/**
 * Christmas week: empty holidays fold like a weekend and carry their name, the worked one keeps
 * its entries and its `+`, and only the forgotten Wednesday warns.
 */
export const Holidays: Story = {
  args: { weeks: holidayDayLogWeeks, hasMore: false },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const christmasEve = canvas.getByRole("region", {
      name: "Thursday, December 24, 2026, public holiday: Christmas Eve",
    });
    await expect(christmasEve).toHaveTextContent("Christmas Eve");
    await expect(christmasEve).not.toHaveTextContent("Nothing logged on a workday");
    await expect(canvas.getAllByText("Nothing logged on a workday")).toHaveLength(1);

    // Display only: a holiday still takes entries.
    await userEvent.click(
      within(christmasEve).getByRole("button", {
        name: "Add entry on Thursday, December 24, 2026",
      }),
    );
    await expect(args.onAddEntry).toHaveBeenCalled();
  },
};

export const HolidaysLight: Story = { ...Holidays, globals: { theme: "light" } };

export const HolidaysPhone: Story = {
  args: { weeks: holidayDayLogWeeks, hasMore: false },
  parameters: { viewport: { defaultViewport: "mobile1" } },
};

export const HolidaysPhoneLight: Story = { ...HolidaysPhone, globals: { theme: "light" } };
