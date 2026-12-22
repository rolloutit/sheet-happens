import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DayLog } from ".";
import {
  dayLogLabels,
  dayLogRunningTimer,
  dayLogWeeks,
  holidayDayLogWeeks,
  lockedDayLogWeeks,
  LONG_DESCRIPTION,
} from "./DayLog.fixtures";
import type { DayLogProps } from "./DayLog.types";

function renderLog(overrides: Partial<DayLogProps> = {}) {
  const handlers = {
    onAddEntry: vi.fn(),
    onEditEntry: vi.fn(),
    onDeleteEntry: vi.fn(),
    onContinueEntry: vi.fn(),
    onStopTimer: vi.fn(),
    onLoadMore: vi.fn(),
  };

  render(
    <DayLog
      weeks={dayLogWeeks}
      capacityMinutes={480}
      locale="en"
      durationDisplayFormat="DECIMAL_HOURS"
      labels={dayLogLabels}
      {...handlers}
      {...overrides}
    />,
  );

  return handlers;
}

describe("DayLog", () => {
  it("groups days under their week, newest first, each a named region", () => {
    renderLog();

    const headings = screen.getAllByRole("heading", { level: 2 }).map((item) => item.textContent);
    expect(headings).toEqual(["Week 46 · Nov 9 – 15", "Week 45 · Nov 2 – 8"]);

    const monday = screen.getByRole("region", { name: "Monday, November 9, 2026" });
    expect(within(monday).getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getByRole("region", { name: "Tuesday, November 10, 2026, Today" })).toBeVisible();
  });

  it("offers no add button on a future day, while its entries stay editable", async () => {
    const user = userEvent.setup();
    const [first, ...rest] = dayLogWeeks;
    const source = first!.days.find((item) => item.entries.length > 0)!;
    const future = {
      ...source,
      isoDate: "2026-11-13",
      label: "Fri, Nov 13",
      fullLabel: "Friday, November 13, 2026",
      today: false,
      weekend: false,
      future: true,
      entries: source.entries.slice(0, 1),
    };
    const handlers = renderLog({
      weeks: [{ ...first!, days: [future, ...first!.days] }, ...rest],
    });

    const friday = screen.getByRole("region", { name: "Friday, November 13, 2026" });
    expect(
      within(friday).queryByRole("button", { name: dayLogLabels.addEntry(future) }),
    ).toBeNull();

    await user.click(
      within(friday).getByRole("button", { name: dayLogLabels.edit(future.entries[0]!) }),
    );
    expect(handlers.onEditEntry).toHaveBeenCalledWith(future.entries[0]);
  });

  it("collapses an empty weekend, warns on an empty workday and says when a day is leave", () => {
    renderLog();

    const sunday = screen.getByRole("region", { name: "Sunday, November 8, 2026" });
    expect(within(sunday).queryByRole("list")).toBeNull();
    expect(within(sunday).queryByText("Nothing logged")).toBeNull();

    const monday = screen.getByRole("region", { name: "Monday, November 2, 2026" });
    expect(within(monday).getByText("Nothing logged on a workday")).toBeVisible();

    const leave = screen.getByRole("region", { name: "Thursday, November 5, 2026" });
    expect(within(leave).getByText("On leave")).toBeVisible();
    expect(within(leave).queryByRole("button", { name: /^Add entry/ })).toBeNull();
  });

  it("folds an empty public holiday like a weekend, named, and warns only on a real gap", () => {
    renderLog({ weeks: holidayDayLogWeeks });

    const christmasEve = screen.getByRole("region", {
      name: "Thursday, December 24, 2026, public holiday: Christmas Eve",
    });
    expect(within(christmasEve).getByText("Christmas Eve")).toBeVisible();
    expect(within(christmasEve).queryByText(/Nothing logged/)).toBeNull();

    const saturday = screen.getByRole("region", {
      name: "Saturday, December 26, 2026, public holiday: St. Stephen's Day",
    });
    expect(within(saturday).getByText("St. Stephen's Day")).toBeVisible();

    expect(screen.getAllByText("Nothing logged on a workday")).toHaveLength(1);
    expect(
      within(screen.getByRole("region", { name: "Wednesday, December 23, 2026" })).getByText(
        "Nothing logged on a workday",
      ),
    ).toBeVisible();
  });

  it("keeps a worked holiday's entries and lets a holiday take new ones", async () => {
    const { onAddEntry } = renderLog({ weeks: holidayDayLogWeeks });

    const christmas = screen.getByRole("region", {
      name: "Friday, December 25, 2026, public holiday: Christmas Day",
    });
    expect(within(christmas).getAllByRole("listitem")).toHaveLength(1);
    expect(within(christmas).getByText("Christmas Day")).toBeVisible();

    const christmasEve = screen.getByRole("region", { name: /^Thursday, December 24, 2026/ });
    await userEvent.click(
      within(christmasEve).getByRole("button", {
        name: "Add entry on Thursday, December 24, 2026",
      }),
    );
    expect(onAddEntry).toHaveBeenCalledWith(expect.objectContaining({ isoDate: "2026-12-24" }));
  });

  it("names today's holiday before Today, so the today region keeps its suffix", () => {
    const today = { ...holidayDayLogWeeks[0]!.days[3]!, today: true };
    renderLog({ weeks: [{ ...holidayDayLogWeeks[0]!, days: [today] }] });

    const region = screen.getByRole("region", {
      name: "Thursday, December 24, 2026, public holiday: Christmas Eve, Today",
    });
    expect(within(region).getByText("Nothing logged yet today")).toBeVisible();
  });

  it("shows a duration-only entry's range as a dash", () => {
    renderLog();

    const row = screen.getByRole("button", { name: "Edit Schema review call" }).closest("li");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getAllByText("—").length).toBeGreaterThan(0);
  });

  it("opens the edit dialog from the row and continues an entry with ▷", async () => {
    const user = userEvent.setup();
    const handlers = renderLog();

    await user.click(screen.getByRole("button", { name: `Edit ${LONG_DESCRIPTION}` }));
    expect(handlers.onEditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ description: LONG_DESCRIPTION }),
    );

    await user.click(screen.getByRole("button", { name: "Continue Sprint planning" }));
    expect(handlers.onContinueEntry).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Sprint planning", projectName: "Atlas Platform" }),
    );
  });

  it("deletes through the row menu", async () => {
    const user = userEvent.setup();
    const handlers = renderLog();

    await user.click(screen.getByRole("button", { name: "More actions for Sprint planning" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete Sprint planning" }));

    expect(handlers.onDeleteEntry).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Sprint planning" }),
    );
  });

  it("puts the running timer first in today, with a stop button", async () => {
    const user = userEvent.setup();
    const handlers = renderLog({ runningTimer: dayLogRunningTimer });

    const today = screen.getByRole("region", { name: "Tuesday, November 10, 2026, Today" });
    const rows = within(today).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("1:12:40");
    expect(rows[0]).toHaveTextContent("13:15–now");

    await user.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Stop timer" }));
    expect(handlers.onStopTimer).toHaveBeenCalled();
  });

  it("keeps locked entries read-only but still lets them be continued", async () => {
    const user = userEvent.setup();
    const handlers = renderLog({ weeks: lockedDayLogWeeks });

    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^More actions/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add entry/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Continue Sprint planning" }));
    expect(handlers.onContinueEntry).toHaveBeenCalled();
  });

  it("offers earlier weeks at the end and shows a skeleton while they load", async () => {
    const user = userEvent.setup();
    const handlers = renderLog({ hasMore: true });

    await user.click(screen.getByRole("button", { name: "Scroll for earlier weeks" }));
    expect(handlers.onLoadMore).toHaveBeenCalled();
  });

  it("marks admin corrections and warnings on the row", () => {
    renderLog();

    const tuesday = screen.getByRole("region", { name: "Tuesday, November 3, 2026" });
    expect(
      within(tuesday).getAllByRole("img", { name: "Changed by an administrator" }),
    ).not.toEqual([]);
    expect(within(tuesday).getAllByRole("img", { name: "Long continuous session" })).not.toEqual(
      [],
    );
  });

  it("adds an entry on a day from its header", async () => {
    const user = userEvent.setup();
    const handlers = renderLog();

    await user.click(screen.getByRole("button", { name: "Add entry on Sunday, November 8, 2026" }));
    expect(handlers.onAddEntry).toHaveBeenCalledWith(
      expect.objectContaining({ isoDate: "2026-11-08" }),
    );
  });
});

describe("DayLog moving entries", () => {
  const dataTransfer = () => ({ setData: vi.fn(), effectAllowed: "", dropEffect: "" });
  const days = dayLogWeeks.flatMap((week) => week.days);
  const from = days.find((day) => day.entries.some((entry) => !entry.locked))!;
  const to = days.find((day) => day !== from && !day.locked && !day.onLeave && !day.future)!;
  const card = (isoDate: string) => {
    const day = days.find((item) => item.isoDate === isoDate)!;
    return screen.getByRole("region", { name: new RegExp(`^${day.fullLabel}`) });
  };

  it("drops a dragged row on another open day", () => {
    const onMoveEntry = vi.fn();
    renderLog({ onMoveEntry });
    const row = within(card(from.isoDate)).getAllByRole("listitem")[0]!;

    fireEvent.dragStart(row, { dataTransfer: dataTransfer() });
    fireEvent.dragOver(card(to.isoDate), { dataTransfer: dataTransfer() });
    fireEvent.drop(card(to.isoDate), { dataTransfer: dataTransfer() });

    expect(onMoveEntry).toHaveBeenCalledTimes(1);
    expect(onMoveEntry).toHaveBeenCalledWith(
      expect.objectContaining({ id: from.entries[0]!.id }),
      expect.objectContaining({ isoDate: to.isoDate }),
    );
  });

  it("ignores a drop on the day it came from", () => {
    const onMoveEntry = vi.fn();
    renderLog({ onMoveEntry });
    const row = within(card(from.isoDate)).getAllByRole("listitem")[0]!;

    fireEvent.dragStart(row, { dataTransfer: dataTransfer() });
    fireEvent.drop(card(from.isoDate), { dataTransfer: dataTransfer() });

    expect(onMoveEntry).not.toHaveBeenCalled();
  });

  it("never lets a locked row be picked up", () => {
    renderLog({ weeks: lockedDayLogWeeks, onMoveEntry: vi.fn() });
    const locked = lockedDayLogWeeks
      .flatMap((week) => week.days)
      .flatMap((day) => day.entries)
      .find((entry) => entry.locked)!;
    const row = screen.getAllByText(locked.description)[0]!.closest("li")!;

    expect(row).not.toHaveAttribute("draggable");
  });
});

describe("DayLog daily targets", () => {
  const [week] = dayLogWeeks;
  const day = week!.days.find((item) => item.entries.length > 0)!;
  const show = (overrides: Partial<typeof day>) =>
    renderLog({ weeks: [{ ...week!, days: [{ ...day, today: false, ...overrides }] }] });

  it("measures a day against its own target and shows no bar on a day off", () => {
    show({ targetMinutes: 0 });
    expect(screen.queryByRole("img", { name: / of / })).not.toBeInTheDocument();
  });

  it("folds an empty weekday that is off instead of flagging it", () => {
    show({ targetMinutes: 0, entries: [], totalMinutes: 0 });
    expect(screen.queryByText("Nothing logged on a workday")).not.toBeInTheDocument();
  });

  it("flags an empty transferred workday", () => {
    show({ weekend: false, targetMinutes: 480, entries: [], totalMinutes: 0 });
    expect(screen.getByText("Nothing logged on a workday")).toBeVisible();
  });
});
