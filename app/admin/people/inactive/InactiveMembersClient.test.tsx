import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import type { AnonymizationDueMember } from "@/src/server/users";

const anonymizeMemberAction = vi.hoisted(() => vi.fn());
const setInactivitySnoozeAction = vi.hoisted(() => vi.fn());

vi.mock("./actions", () => ({
  archiveInactiveMemberAction: vi.fn(),
  setInactivitySnoozeAction,
}));
vi.mock("../actions", () => ({
  anonymizeMemberAction,
  getAnonymizationPreviewAction: async () => ({
    status: "success",
    preview: { sickNotes: 0, unsentSickNotes: 0, payslips: 1, invoices: 0, contracts: 0 },
  }),
}));

const { InactiveMembersClient } = await import("./InactiveMembersClient");

const due: AnonymizationDueMember = {
  id: "d1",
  name: "Kiss Anna",
  email: "anna@example.com",
  lastRecord: { date: "2026-03-14", kind: "payslip" },
  archivedOn: "2027-05-10",
  retentionEndsOn: "2034-12-31",
  snoozedUntil: null,
  snoozedByName: null,
};

function renderPage(anonymizable: AnonymizationDueMember[]) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <InactiveMembersClient members={[]} anonymizable={anonymizable} retentionYears={8} />
    </NextIntlClientProvider>,
  );
}

describe("members who can be anonymized", () => {
  it("has no section without such a member", () => {
    renderPage([]);
    expect(screen.queryByRole("region", { name: "Can be anonymized" })).not.toBeInTheDocument();
  });

  it("snoozes the question for a year, and asks again", async () => {
    setInactivitySnoozeAction.mockResolvedValue({ status: "success", message: "Saved." });
    const { unmount } = renderPage([due]);
    fireEvent.click(screen.getAllByRole("button", { name: "Don't ask for a year: Kiss Anna" })[0]!);
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
    expect(setInactivitySnoozeAction).toHaveBeenLastCalledWith("d1", true);
    unmount();

    renderPage([{ ...due, snoozedUntil: "2036-01-02", snoozedByName: "Admin" }]);
    expect(screen.getAllByText(/Not asking until Jan 2, 2036\. Asked by Admin/)[0]).toBeVisible();
    fireEvent.click(screen.getAllByRole("button", { name: "Ask again: Kiss Anna" })[0]!);
    await waitFor(() => expect(setInactivitySnoozeAction).toHaveBeenLastCalledWith("d1", false));
  });

  it("anonymizes only after the name is typed in the usual dialog", async () => {
    anonymizeMemberAction.mockResolvedValue({ status: "success", message: "Done." });
    renderPage([due]);
    const section = screen.getByRole("region", { name: "Can be anonymized" });
    expect(section).toHaveTextContent("8 full years");
    expect(section).toHaveTextContent("Payslip");

    fireEvent.click(within(section).getAllByRole("button", { name: "Anonymize Kiss Anna" })[0]!);
    const confirm = await screen.findByRole("button", { name: "Anonymize for good" });
    await screen.findByText(/1 payslip/);
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Kiss Anna" } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(anonymizeMemberAction).toHaveBeenCalledWith("d1", false));
    expect(await screen.findByText("Done.")).toBeInTheDocument();
    expect(confirm).not.toBeInTheDocument();
  });
});
