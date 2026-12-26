import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import { contractFieldKeys } from "@/src/lib/contracts";
import { buildAmendmentContent } from "@/src/server/contracts/amendment-content";
import { buildOrderContent } from "@/src/server/contracts/order-content";
import type { ContractForEditing } from "@/src/server/contracts";
import { buildTerminationContent } from "@/src/server/contracts/termination-content";
import {
  amendmentDetails,
  amendmentValues,
  noticeInput,
  orderDetails,
  terminationDetails,
} from "@/src/server/contracts/test-support";

const actions = vi.hoisted(() => ({
  getContractAction: vi.fn(),
  saveContractAction: vi.fn(),
  saveContractDetailsAction: vi.fn(),
}));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push }) }));
vi.mock("../actions", () => actions);

const { ContractEditorClient } = await import("./ContractEditorClient");

function orderWith(taxNumber: string | null): ContractForEditing {
  const details = { ...orderDetails, "contractor.taxNumber": taxNumber };
  const content = (language: "hu" | "en") =>
    buildOrderContent({ language, details, reference: "REF-1", replacesEarlierPay: false });
  return {
    ...{ id: "o1", status: "DRAFT", version: 1, reference: "REF-1", revision: 1, stale: false },
    ...{ memberId: "m1", memberName: "Kiss Anna", projectName: "Atlas", assignmentId: "a1" },
    ...{ kind: "order", languages: ["hu", "en"] },
    values: {
      fee: { amount: "40", currencyCode: "EUR" },
      previousFee: null,
      effectiveFrom: "2027-02-01",
      issuedOn: "2027-01-15",
    },
    content: { hu: content("hu"), en: content("en") },
    checkLanguage: "en",
    form: {
      fields: [...contractFieldKeys("order")],
      details,
      missing: taxNumber ? [] : ["contractor.taxNumber"],
      suggestions: {},
      quickPartner: null,
    },
  };
}

it("keeps the details from the form when the text cannot be saved", async () => {
  actions.saveContractAction.mockResolvedValue({ status: "error", message: "x", code: "conflict" });
  actions.saveContractDetailsAction.mockResolvedValue({ status: "success", data: null });
  actions.getContractAction.mockResolvedValue({ status: "success", data: orderWith("99-TAX") });
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ContractEditorClient initialContract={orderWith(null)} />
    </NextIntlClientProvider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "I checked it" }));
  fireEvent.click(screen.getByRole("button", { name: "Fill in missing details" }));
  const dialog = within(screen.getByRole("dialog"));
  const contractor = within(dialog.getByRole("region", { name: "The subcontractor" }));
  fireEvent.change(contractor.getByRole("textbox"), { target: { value: "99-TAX" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save details" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(actions.saveContractDetailsAction).toHaveBeenCalledWith(
    { memberId: "m1", assignmentId: "a1" },
    { "contractor.taxNumber": "99-TAX" },
  );
  expect(actions.saveContractAction).toHaveBeenCalled();
  expect(screen.getByRole("article")).toHaveTextContent("99-TAX");
  expect(screen.getByRole("button", { name: "Load the latest version" })).toBeVisible();
});

it("shows an amendment in its one language, without what belongs to a project", async () => {
  actions.saveContractAction.mockResolvedValue({ status: "success", data: { revision: 2 } });
  const amendment: ContractForEditing = {
    ...orderWith("1"),
    ...{ kind: "amendment", languages: ["hu"], checkLanguage: null },
    ...{ projectName: null, assignmentId: null, values: amendmentValues },
    content: { hu: buildAmendmentContent(amendmentDetails) },
    form: {
      ...{ fields: [...contractFieldKeys("amendment")], details: amendmentDetails },
      ...{ missing: [], suggestions: {}, quickPartner: null },
    },
  };
  const { unmount } = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ContractEditorClient initialContract={amendment} />
    </NextIntlClientProvider>,
  );

  const sheet = within(screen.getByRole("article", { name: "Text of the amendment" }));
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Remember the project/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Finish and download" })).toBeEnabled();

  // The clauses with an amount or the first day stay, the others can go.
  expect(sheet.queryByRole("button", { name: "Remove clause 1" })).not.toBeInTheDocument();
  expect(sheet.queryByRole("button", { name: "Remove clause 2" })).not.toBeInTheDocument();
  fireEvent.click(sheet.getByRole("button", { name: "Remove clause 4" }));
  unmount();
  await waitFor(() =>
    expect(actions.saveContractAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ checkLanguage: null, content: { hu: expect.anything() } }),
    ),
  );
});

it("takes the dates of a termination from its form, and goes back there with the text saved", async () => {
  actions.saveContractAction.mockResolvedValue({ status: "success", data: { revision: 2 } });
  const notice: ContractForEditing = {
    ...orderWith("1"),
    ...{ kind: "employerNotice", languages: ["hu"], checkLanguage: null },
    ...{ projectName: null, assignmentId: null },
    values: { ...amendmentValues, fee: null, previousFee: null, effectiveFrom: "2027-02-14" },
    content: { hu: buildTerminationContent(terminationDetails, noticeInput) },
    form: {
      ...{ fields: [...contractFieldKeys("employerNotice")], details: terminationDetails },
      ...{ missing: [], suggestions: {}, quickPartner: null },
    },
  };
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ContractEditorClient initialContract={notice} />
    </NextIntlClientProvider>,
  );
  expect(container.querySelector('input[type="date"]')).toBeNull();
  expect(screen.queryByLabelText(/date/i)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Back to the form" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/admin/people/m1/termination"));
});
