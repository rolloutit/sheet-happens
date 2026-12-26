import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import { amendmentRow, orderRow, type ContractRow } from "@/app/admin/contracts/contract-rows";
import type { AmendmentStatusRow, ContractSummary, OrderStatusRow } from "@/src/server/contracts";

const actions = vi.hoisted(() => ({
  getPayChangeContextAction: vi.fn(() => new Promise(() => {})),
  getSalaryProposalsAction: vi.fn(),
  removeBaseSalaryAction: vi.fn(),
  saveFirstSalariesAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/admin/contracts/actions", () => ({}));
vi.mock("./client-billing-actions", () => actions);

const { ContractsSection } = await import("./ContractsSection");

const signed: ContractSummary = {
  id: "v1",
  status: "SIGNED",
  version: 1,
  effectiveFrom: "2027-02-01",
  amount: "40",
  currencyCode: "EUR",
  previous: { amount: "38", currencyCode: "EUR" },
  hasText: true,
  hasSignedFile: true,
};
const corrected: ContractSummary = {
  ...signed,
  ...{ id: "v2", status: "DOWNLOADED", version: 2, amount: "42", hasSignedFile: false },
};
const row: OrderStatusRow = {
  assignmentId: "a1",
  memberId: "m1",
  memberName: "Kiss Anna",
  projectId: "p1",
  projectName: "Atlas",
  projectColorToken: "teal",
  effectiveFrom: "2027-02-01",
  amount: "42",
  currencyCode: "EUR",
  isCurrent: true,
  ended: false,
  state: "signed",
  document: signed,
  ...{ amountDiffers: true, previousDiffers: false },
  history: [corrected, signed],
};

function renderSection(rows: ContractRow[]) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ContractsSection kind={rows[0]!.kind} rows={rows} currencyOptions={[]} />
    </NextIntlClientProvider>,
  );
}

describe("the list of orders", () => {
  it("takes the signed copy of a corrected order next to the signed first one", () => {
    renderSection([orderRow(row)]);
    fireEvent.click(screen.getAllByRole("button", { name: /^Manage/ })[0]!);
    const uploads = within(screen.getByRole("dialog")).getAllByRole("button", {
      name: /^Upload signed copy/,
    });
    expect(uploads).toHaveLength(1);
    fireEvent.click(uploads[0]!);
    expect(screen.getByRole("checkbox", { name: /the PDF also says 42 EUR\/h/ })).toBeVisible();
  });

  it("keeps ended work apart, with its orders but without new ones", () => {
    renderSection([orderRow({ ...row, ended: true, memberName: "Volt Kolléga" })]);
    expect(screen.queryByText("Volt Kolléga")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Ended" }));
    expect(screen.getAllByText("Volt Kolléga")[0]).toBeVisible();

    fireEvent.click(screen.getAllByRole("button", { name: /^Manage/ })[0]!);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("link", { name: /^Signed PDF/ })).toBeVisible();
    expect(dialog.queryByRole("button", { name: "Edit details" })).not.toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: /made elsewhere/ })).not.toBeInTheDocument();
  });
});

describe("the list of salaries and amendments", () => {
  const employee: AmendmentStatusRow = {
    ...{ memberId: "m2", memberName: "Nagy Béla", isCurrent: true, ended: false },
    ...{ salary: { amount: "345000", currencyCode: "HUF" }, effectiveFrom: "2027-02-01" },
    ...{ state: "missing", document: null, amountDiffers: false, previousDiffers: false },
    history: [],
    periods: [
      {
        ...{ id: "s1", validFrom: "2025-03-01", validTo: "2027-02-01" },
        ...{ amount: "310000", currencyCode: "HUF" },
      },
      {
        ...{ id: "s2", validFrom: "2027-02-01", validTo: null },
        ...{ amount: "345000", currencyCode: "HUF" },
      },
    ],
  };

  it("asks for a salary where there is none, and makes no document for the first one", () => {
    renderSection([
      amendmentRow({
        ...{ ...employee, salary: null, effectiveFrom: null, state: "unknown", periods: [] },
      }),
      amendmentRow({ ...employee, memberId: "m3", memberName: "Első Bér", state: "original" }),
    ]);
    expect(screen.getAllByText("Not entered yet")[0]).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Create amendment/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Change salary: Első Bér" })[0]).toBeVisible();
    fireEvent.click(screen.getAllByRole("button", { name: "Enter salary: Nagy Béla" })[0]!);
    expect(screen.getByRole("dialog", { name: "Change pay: Nagy Béla" })).toBeVisible();
  });

  it("warns about a signed amendment that states another earlier salary", () => {
    renderSection([
      amendmentRow({ ...employee, state: "signed", document: signed, previousDiffers: true }),
    ]);
    expect(
      screen.getAllByText("The amendment states another earlier salary than the app")[0],
    ).toBeVisible();
    expect(screen.queryByText(/^The amendment says/)).not.toBeInTheDocument();
  });

  it("lists every salary and takes a mistyped one out after a question", async () => {
    actions.removeBaseSalaryAction.mockResolvedValue({ status: "success", message: "Gone." });
    renderSection([amendmentRow(employee)]);
    fireEvent.click(screen.getAllByRole("button", { name: /^Manage/ })[0]!);
    const dialog = within(screen.getByRole("dialog"));
    // The last day it was paid, not the first day of the next one.
    expect(dialog.getByText(/310,000.HUF\/month, Mar 1, 2025 – Jan 31, 2027/)).toBeVisible();

    fireEvent.click(dialog.getByRole("button", { name: /^Remove: 345,000/ }));
    expect(actions.removeBaseSalaryAction).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Remove salary" }));
    await waitFor(() => expect(screen.getByText("Gone.")).toBeVisible());
    expect(actions.removeBaseSalaryAction).toHaveBeenCalledWith("s2");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("fills in the missing salaries from the payslips, and saves nothing by itself", async () => {
    const missing = amendmentRow({
      ...{ ...employee, salary: null, effectiveFrom: null, state: "unknown", periods: [] },
      ...{ memberId: "m9", memberName: "Nagy Béla" },
    });
    const first = { memberId: "m9", validFrom: "2026-04-01", amount: "654321" };
    actions.getSalaryProposalsAction.mockResolvedValue({
      status: "success",
      data: [
        {
          ...{ memberId: "m9", memberName: "Nagy Béla", status: "found" },
          salary: {
            ...{ amount: "654321.00", currencyCode: "HUF", month: "2026-11" },
            ...{ validFrom: first.validFrom, basis: "change", isUnpaid: false },
          },
        },
      ],
    });
    actions.saveFirstSalariesAction
      .mockResolvedValueOnce({ status: "error", message: "Refused." })
      .mockResolvedValueOnce({ status: "success", message: "Saved." });
    renderSection([amendmentRow(employee), missing]);
    expect(screen.getByText(/^1 employee has no base salary/)).toBeVisible();
    expect(actions.getSalaryProposalsAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Fill in from payslips" }));
    const save = await screen.findByRole("button", { name: "Save 1 salary" });
    expect(actions.saveFirstSalariesAction).not.toHaveBeenCalled();
    fireEvent.click(save);
    // What was corrected stays there after a refusal.
    expect(await screen.findByText("Refused.")).toBeVisible();
    // The refusal shows a moment before the button can be pressed again.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save 1 salary" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save 1 salary" }));
    expect(await screen.findByText("Saved.")).toBeVisible();
    expect(actions.saveFirstSalariesAction).toHaveBeenLastCalledWith([first]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers no payslips when everybody has a salary, or had one before being hired again", () => {
    const hiredAgain = amendmentRow({
      ...{ ...employee, salary: null, effectiveFrom: null, state: "unknown", memberId: "m9" },
    });
    renderSection([amendmentRow(employee), hiredAgain]);
    expect(screen.queryByRole("button", { name: "Fill in from payslips" })).toBeNull();
  });
});
