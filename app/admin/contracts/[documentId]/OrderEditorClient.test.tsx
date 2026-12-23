import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import { buildOrderContent } from "@/src/server/contracts/order-content";
import type { OrderForEditing } from "@/src/server/contracts";
import { orderDetails } from "@/src/server/contracts/test-support";

const actions = vi.hoisted(() => ({
  getOrderAction: vi.fn(),
  saveOrderAction: vi.fn(),
  saveOrderDetailsAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("../actions", () => actions);

const { OrderEditorClient } = await import("./OrderEditorClient");

function orderWith(taxNumber: string | null): OrderForEditing {
  const details = { ...orderDetails, "contractor.taxNumber": taxNumber };
  const content = (language: "hu" | "en") =>
    buildOrderContent({ language, details, reference: "REF-1", replacesEarlierPay: false });
  return {
    ...{ id: "o1", status: "DRAFT", version: 1, reference: "REF-1", revision: 1, stale: false },
    ...{ memberId: "m1", memberName: "Kiss Anna", projectName: "Atlas", assignmentId: "a1" },
    values: {
      fee: { amount: "40", currencyCode: "EUR" },
      previousFee: null,
      effectiveFrom: "2027-02-01",
      issuedOn: "2027-01-15",
    },
    content: { hu: content("hu"), en: content("en") },
    checkLanguage: "en",
    form: { details, missing: taxNumber ? [] : ["contractor.taxNumber"], suggestions: {} },
  };
}

it("keeps the details from the form when the text cannot be saved", async () => {
  actions.saveOrderAction.mockResolvedValue({ status: "error", message: "x", code: "conflict" });
  actions.saveOrderDetailsAction.mockResolvedValue({ status: "success", data: null });
  actions.getOrderAction.mockResolvedValue({ status: "success", data: orderWith("99-TAX") });
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <OrderEditorClient initialOrder={orderWith(null)} />
    </NextIntlClientProvider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "I checked it" }));
  fireEvent.click(screen.getByRole("button", { name: "Fill in missing details" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "99-TAX" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save details" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(actions.saveOrderDetailsAction).toHaveBeenCalledWith("a1", {
    "contractor.taxNumber": "99-TAX",
  });
  expect(actions.saveOrderAction).toHaveBeenCalled();
  expect(screen.getByRole("article")).toHaveTextContent("99-TAX");
  expect(screen.getByRole("button", { name: "Load the latest version" })).toBeVisible();
});
