import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import type { AttendanceCell } from "@/src/server/attendance/attendance-month";

const setAttendanceDayAction = vi.fn();
const clearAttendanceDayAction = vi.fn();
const refresh = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh }) }));
vi.mock("@/src/components/sheet/Toast", () => ({ notify: vi.fn() }));
vi.mock("./actions", () => ({
  setAttendanceDayAction: (...args: unknown[]) => setAttendanceDayAction(...args),
  clearAttendanceDayAction: (...args: unknown[]) => clearAttendanceDayAction(...args),
}));

const { AttendanceDayCell, parseTimeValue } = await import("./AttendanceDayCell");

const MEMBER = "7f1c2a3e-5b6d-4e8f-9a0b-1c2d3e4f5a6b";

function renderCell(cell: AttendanceCell, onRecordLeave = vi.fn()) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <table>
        <tbody>
          <tr>
            <AttendanceDayCell
              cell={cell}
              memberId={MEMBER}
              name="Kovács Dóra"
              date="2026-12-07"
              valueLabel="09:00–17:00"
              onRecordLeave={onRecordLeave}
            >
              09:00–17:00
            </AttendanceDayCell>
          </tr>
        </tbody>
      </table>
    </NextIntlClientProvider>,
  );
  return onRecordLeave;
}

const work: AttendanceCell = { kind: "work", start: 540, end: 1020, minutes: 480 };

beforeEach(() => vi.clearAllMocks());

describe("AttendanceDayCell", () => {
  it("saves corrected hours as minutes and refreshes the table", async () => {
    setAttendanceDayAction.mockResolvedValue({ status: "success" });
    renderCell(work);

    fireEvent.click(screen.getByRole("button", { name: /Kovács Dóra, Dec 7.*09:00–17:00\. Edit/ }));
    fireEvent.change(screen.getByLabelText("Start"), { target: { value: "08:00" } });
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "16:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(setAttendanceDayAction).toHaveBeenCalledWith({
        memberId: MEMBER,
        date: "2026-12-07",
        start: 480,
        end: 960,
      }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("refuses an end before the start without calling the server", () => {
    renderCell(work);
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "08:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByRole("alert")).toHaveTextContent("The end must be after the start.");
    expect(setAttendanceDayAction).not.toHaveBeenCalled();
  });

  it("marks a corrected day and offers to take the correction back", async () => {
    clearAttendanceDayAction.mockResolvedValue({ status: "success" });
    renderCell({ ...work, start: 480, end: 960, edited: true });

    const trigger = screen.getByRole("button", { name: /\(corrected\)\. Edit/ });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Back to the schedule" }));

    await waitFor(() =>
      expect(clearAttendanceDayAction).toHaveBeenCalledWith({
        memberId: MEMBER,
        date: "2026-12-07",
      }),
    );
  });

  it("saves the 09:00–17:00 it starts from on a day without hours", async () => {
    setAttendanceDayAction.mockResolvedValue({ status: "success" });
    renderCell({ kind: "weekend" });
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(setAttendanceDayAction).toHaveBeenCalledWith({
        memberId: MEMBER,
        date: "2026-12-07",
        start: 540,
        end: 1020,
      }),
    );
  });

  it("does not write a worked day's own hours back unchanged", () => {
    renderCell(work);
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(setAttendanceDayAction).not.toHaveBeenCalled();
  });

  it("says why hours that run into the half on leave are refused", async () => {
    setAttendanceDayAction.mockResolvedValue({ status: "leaveHalf" });
    renderCell({
      kind: "halfLeave",
      leave: "vacation",
      part: "MORNING",
      start: 780,
      end: 1020,
      minutes: 240,
    });
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    fireEvent.change(screen.getByLabelText("Start"), { target: { value: "12:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The hours cannot run into the half day on leave.",
    );
  });

  it("hands the day to the leave form", () => {
    const onRecordLeave = renderCell({ kind: "weekend" });
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    fireEvent.click(screen.getByRole("button", { name: "Record leave for this day…" }));

    expect(onRecordLeave).toHaveBeenCalledWith({
      memberId: MEMBER,
      name: "Kovács Dóra",
      date: "2026-12-07",
    });
  });

  it("sends a full-day leave to the leave page instead of editing it", () => {
    renderCell({ kind: "leave", leave: "vacation" });
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));

    expect(screen.queryByLabelText("Start")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open on the Leave page" })).toHaveAttribute(
      "href",
      `/admin/leave?month=2026-12&member=${MEMBER}&hr=all`,
    );
  });

  it("is not a button on a day the person was not employed", () => {
    renderCell({ kind: "none" });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("parseTimeValue", () => {
  it("reads HH:MM and nothing else", () => {
    expect(parseTimeValue("08:30")).toBe(510);
    expect(parseTimeValue("23:59")).toBe(1439);
    expect(parseTimeValue("24:00")).toBeNull();
    expect(parseTimeValue("8:30")).toBeNull();
    expect(parseTimeValue("")).toBeNull();
  });
});
