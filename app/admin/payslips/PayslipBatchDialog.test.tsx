import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import type { PayslipBatchReview } from "@/src/lib/payslip-batch";

const actions = vi.hoisted(() => ({
  reviewPayslipBatchAction: vi.fn(),
  readPayslipBatchPagesAction: vi.fn(),
  importPayslipBatchAction: vi.fn(),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("./actions", () => actions);

const { PayslipBatchDialog } = await import("./PayslipBatchDialog");

const base = { month: "2026-11", newEmployee: null };
const review: PayslipBatchReview = {
  month: "2026-11",
  uploaded: [],
  employees: [
    { id: "elek", name: "Elek Teszt", email: "elek@example.com", active: true },
    { id: "anna", name: "Anna Minta", email: "anna@example.com", active: true },
    { id: "dora", name: "Dóra Példa", email: "dora@example.com", active: true },
  ],
  items: [
    {
      ...{ ...base, pages: [1], printedName: "Teszt Elek", memberId: "elek" },
      ...{ reasons: [], selected: true },
    },
    {
      ...{ ...base, pages: [2], printedName: "Minta Anna Mária", memberId: "anna" },
      ...{ reasons: ["partial_name"], selected: false },
    },
  ],
};
const file = new File(["%PDF-1.7"], "berjegyzek.pdf", { type: "application/pdf" });
const onClose = vi.fn();

async function open() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <PayslipBatchDialog onClose={onClose} />
    </NextIntlClientProvider>,
  );
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files: [file] } });
}
const sent = (call: unknown[], name: string) => JSON.parse(String((call[0] as FormData).get(name)));

/** Buttons are off until the server's answer is on the screen for good. */
async function enabledButton(name: string) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

describe("PayslipBatchDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn(() => "blob:pages");
    URL.revokeObjectURL = vi.fn();
    actions.reviewPayslipBatchAction.mockResolvedValue({ status: "success", review });
    actions.readPayslipBatchPagesAction.mockResolvedValue({
      status: "success",
      pdf: new Uint8Array([1]),
    });
  });

  it("opens at the first page that needs a look, and shows it", async () => {
    await open();
    await screen.findByRole("listitem", { name: /^Minta Anna Mária/ });
    await screen.findByTitle(/Minta Anna Mária/);
    expect(sent(actions.readPayslipBatchPagesAction.mock.calls[0]!, "pages")).toEqual([2]);
    expect(actions.importPayslipBatchAction).not.toHaveBeenCalled();
    const missing = screen.getByRole("region", { name: /No payslip in the PDF/ });
    expect(
      within(missing)
        .getAllByRole("listitem")
        .map((entry) => entry.textContent),
    ).toEqual(["Dóra Példa"]);
  });

  it("uploads the ticked ones only, then says how each went", async () => {
    actions.importPayslipBatchAction.mockResolvedValue({
      status: "success",
      results: [
        {
          ...{ pages: [1], name: "Elek Teszt", month: "2026-11", status: "uploaded" },
          ...{ invitation: null, leaveReconciliation: { status: "skipped", reason: "no_text" } },
        },
        {
          ...{ pages: [2], name: "Anna Minta", month: "2026-11", status: "failed" },
          reason: "already_uploaded",
        },
      ],
    });
    await open();
    const unsure = await screen.findByRole("listitem", { name: /^Minta Anna Mária/ });
    await enabledButton("Finish (1)");
    fireEvent.click(within(unsure).getByRole("checkbox"));
    fireEvent.click(await enabledButton("Finish (2)"));

    await screen.findByText("1 payslip uploaded, 1 failed.");
    expect(sent(actions.importPayslipBatchAction.mock.calls[0]!, "decisions")).toEqual([
      { pages: [1], month: "2026-11", memberId: "elek", replace: false },
      { pages: [2], month: "2026-11", memberId: "anna", replace: false },
    ]);
    expect(screen.getByText(/was uploaded for this month in the meantime/)).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledOnce();

    fireEvent.click(await enabledButton("Back to the ones left out"));
    await screen.findByRole("list", { name: "Payslips in the PDF" });
    expect(actions.reviewPayslipBatchAction).toHaveBeenCalledTimes(2);
  });

  it("stays on the file when the PDF cannot be read", async () => {
    actions.reviewPayslipBatchAction.mockResolvedValue({ status: "error", message: "Unreadable" });
    await open();
    await screen.findByText("Unreadable");
    await waitFor(() => expect(document.querySelector('input[type="file"]')).toBeEnabled());
  });

  it("keeps what was checked when the server cannot be reached", async () => {
    actions.importPayslipBatchAction.mockRejectedValue(new Error("offline"));
    await open();
    fireEvent.click(await enabledButton("Finish (1)"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("The PDF could not be processed."),
    );
    expect(screen.getByRole("listitem", { name: /^Teszt Elek/ })).toBeInTheDocument();
  });
});
