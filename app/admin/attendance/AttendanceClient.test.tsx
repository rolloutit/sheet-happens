import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("./actions", () => ({
  acknowledgeAttendanceMonthAction: vi.fn(),
  sendAttendanceToAccountantAction: vi.fn(),
}));

const { LoggedHoursCell, leaveBackground } = await import("./AttendanceClient");

function renderCell(props: Partial<Parameters<typeof LoggedHoursCell>[0]> = {}) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <LoggedHoursCell
        name="Kovács Anna"
        monthLabel="November 2026"
        scheduledMinutes={160 * 60}
        logged={{
          minutes: 80 * 60,
          projects: [
            { projectId: "p1", name: "Nimbus", colorToken: "blue", minutes: 60 * 60 },
            { projectId: "p2", name: "Internal", colorToken: "slate", minutes: 20 * 60 },
          ],
        }}
        {...props}
      />
    </NextIntlClientProvider>,
  );
}

describe("LoggedHoursCell", () => {
  it("shows logged hours with utilization against the record's hours", () => {
    renderCell();
    const trigger = screen.getByRole("button", { name: /Kovács Anna's logged hours/ });
    expect(trigger).toHaveTextContent("80.00 h (50%)");
  });

  it("opens the project breakdown on click", () => {
    renderCell();
    fireEvent.click(screen.getByRole("button", { name: /Kovács Anna's logged hours/ }));

    const breakdown = screen.getByRole("table", { name: /Kovács Anna's logged hours/ });
    const rows = within(breakdown).getAllByRole("row");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Nimbus60.00 h",
      "Internal20.00 h",
      "Total80.00 h",
    ]);
    expect(screen.getByText(/Utilization: 50% of the record's 160.00 h/)).toBeInTheDocument();
  });

  it("shows no percentage when nothing was scheduled", () => {
    renderCell({ scheduledMinutes: 0, logged: undefined });
    const trigger = screen.getByRole("button", { name: /Kovács Anna's logged hours/ });
    expect(trigger.textContent).toBe("0.00 h");

    fireEvent.click(trigger);
    expect(screen.getByText("Nothing logged this month.")).toBeInTheDocument();
  });
});

describe("leaveBackground", () => {
  it("tints a vacation day mint and a sick day lavender", () => {
    expect(leaveBackground({ kind: "leave", leave: "vacation" })).toEqual({
      backgroundColor: "var(--accent-soft)",
    });
    expect(leaveBackground({ kind: "leave", leave: "sick" })).toEqual({
      backgroundColor: "var(--settled-soft)",
    });
  });

  it("fills only the half that was taken", () => {
    expect(
      leaveBackground({
        kind: "halfLeave",
        leave: "vacation",
        part: "AFTERNOON",
        start: 540,
        end: 780,
        minutes: 240,
      }),
    ).toEqual({
      backgroundImage: "linear-gradient(to right, transparent 50%, var(--accent-soft) 50%)",
    });
    expect(leaveBackground({ kind: "twoHalves", morning: "sick", afternoon: "vacation" })).toEqual({
      backgroundImage: "linear-gradient(to right, var(--settled-soft) 50%, var(--accent-soft) 50%)",
    });
  });

  it("leaves work days alone", () => {
    expect(leaveBackground({ kind: "work", start: 540, end: 1020, minutes: 480 })).toBeUndefined();
  });
});
