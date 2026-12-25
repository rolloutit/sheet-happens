import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SheetToaster } from "@/src/components/sheet/Toast";
import messages from "@/messages/en.json";

import { QuickEntryProvider, useSaveQuickEntry } from ".";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const entry = {
  projectId: "atlas",
  description: "Code review",
  durationMinutes: 150,
  localDate: "2026-12-23",
};
const saveAction = vi.fn();
const undoAction = vi.fn();

function SaveButton() {
  const save = useSaveQuickEntry();
  return <button onClick={() => save?.(entry, "Code review · 2.5 h")}>Save</button>;
}

async function save() {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <QuickEntryProvider saveAction={saveAction} undoAction={undoAction}>
        <SaveButton />
      </QuickEntryProvider>
      <SheetToaster />
    </NextIntlClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  return user;
}

describe("QuickEntryProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    saveAction.mockResolvedValue({ status: "success", message: "", timeEntryId: "entry-1" });
    undoAction.mockResolvedValue({ status: "success", message: "" });
  });

  it("saves, says what was saved, and takes it back", async () => {
    const user = await save();

    expect(await screen.findByText("Time entry saved.")).toBeInTheDocument();
    expect(screen.getByText("Code review · 2.5 h")).toBeInTheDocument();
    expect(saveAction).toHaveBeenCalledExactlyOnceWith({ ...entry, source: "FORM" });
    expect(refresh).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Time entry undone.")).toBeInTheDocument();
    expect(undoAction).toHaveBeenCalledExactlyOnceWith({ timeEntryId: "entry-1" });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("shows why it was not saved, a lost connection included", async () => {
    saveAction.mockResolvedValueOnce({ status: "error", message: "This week is closed." });
    const user = await save();
    expect(await screen.findByText("This week is closed.")).toBeInTheDocument();

    saveAction.mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.getByText("The time entry could not be saved or undone.")).toBeInTheDocument(),
    );
    expect(refresh).not.toHaveBeenCalled();
  });
});
