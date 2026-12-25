import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { Calendar } from ".";
import type { CalendarRangeValue } from "./Calendar.types";

function ControlledRange({ initial = {} }: { initial?: CalendarRangeValue }) {
  const [value, setValue] = useState<CalendarRangeValue>(initial);
  return (
    <>
      <Calendar mode="range" locale="en" min="2026-10-01" value={value} onValueChange={setValue} />
      <output data-testid="range">{`${value.from ?? "-"} to ${value.to ?? "-"}`}</output>
    </>
  );
}

function YearsCalendar({
  value: initial,
  min,
  max,
}: {
  value?: string;
  min?: string;
  max?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Calendar
        locale="en"
        navigation="years"
        min={min}
        max={max}
        value={value}
        onValueChange={setValue}
      />
      <output data-testid="value">{value ?? "none"}</output>
    </>
  );
}

const day = (name: string) => screen.getByRole("button", { name: new RegExp(name) });

describe("Calendar range mode", () => {
  it("picks a range with two clicks", async () => {
    render(<ControlledRange />);
    await userEvent.click(day("October 22, 2026"));
    await userEvent.click(day("October 27, 2026"));

    expect(screen.getByTestId("range")).toHaveTextContent("2026-10-22 to 2026-10-27");
  });

  it("starts over when a multi-day range is already complete", async () => {
    render(<ControlledRange initial={{ from: "2026-10-05", to: "2026-10-09" }} />);
    await userEvent.click(day("October 20, 2026"));

    expect(screen.getByTestId("range")).toHaveTextContent("2026-10-20 to -");
  });
});

describe("Calendar year navigation", () => {
  // The year list scrolls to its active row, and jsdom has no layout to scroll.
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("reaches a date decades back in a few clicks", async () => {
    render(<YearsCalendar value="2026-06-24" />);
    await userEvent.click(screen.getByRole("combobox", { name: /^Year/ }));
    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "1990{Enter}");
    await userEvent.click(day("June 12, 1990"));

    expect(screen.getByTestId("value")).toHaveTextContent("1990-06-12");
  });

  it("offers only the years inside the bounds and stays inside them", async () => {
    render(<YearsCalendar value="2025-11-05" min="2024-03-10" max="2026-02-20" />);
    await userEvent.click(screen.getByRole("combobox", { name: /^Year/ }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "2026",
      "2025",
      "2024",
    ]);

    // November 2026 is past the last month, so the calendar shows that one instead.
    await userEvent.click(screen.getByRole("option", { name: "2026" }));
    expect(day("February 20, 2026")).toBeEnabled();
    expect(day("February 21, 2026")).toBeDisabled();
  });

  it("keeps the selects in step with the arrows", async () => {
    render(<YearsCalendar value="2026-01-15" />);
    await userEvent.click(screen.getByRole("button", { name: "Previous month" }));

    expect(screen.getByRole("combobox", { name: /^Year/ })).toHaveTextContent("2025");
    expect(screen.getByRole("combobox", { name: "Month" })).toHaveTextContent("December");
  });
});
