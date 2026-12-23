import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import type { OrderDocumentSummary, OrderStatusRow } from "@/src/server/contracts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/admin/contracts/actions", () => ({}));

const { OrdersSection } = await import("./OrdersSection");

const signed: OrderDocumentSummary = {
  id: "v1",
  status: "SIGNED",
  version: 1,
  effectiveFrom: "2027-02-01",
  hourlyRate: "40",
  currencyCode: "EUR",
  hasText: true,
  hasSignedFile: true,
};
const corrected: OrderDocumentSummary = {
  ...signed,
  ...{ id: "v2", status: "DOWNLOADED", version: 2, hourlyRate: "42", hasSignedFile: false },
};
const row: OrderStatusRow = {
  assignmentId: "a1",
  memberId: "m1",
  memberName: "Kiss Anna",
  projectId: "p1",
  projectName: "Atlas",
  projectColorToken: "teal",
  effectiveFrom: "2027-02-01",
  hourlyRate: "42",
  currencyCode: "EUR",
  isCurrent: true,
  ended: false,
  state: "signed",
  document: signed,
  amountDiffers: true,
  history: [corrected, signed],
};

function renderSection(rows: OrderStatusRow[]) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <OrdersSection rows={rows} />
    </NextIntlClientProvider>,
  );
}

describe("the list of orders", () => {
  it("takes the signed copy of a corrected order next to the signed first one", () => {
    renderSection([row]);
    fireEvent.click(screen.getAllByRole("button", { name: /^Manage/ })[0]!);
    const uploads = within(screen.getByRole("dialog")).getAllByRole("button", {
      name: /^Upload signed copy/,
    });
    expect(uploads).toHaveLength(1);
    fireEvent.click(uploads[0]!);
    expect(screen.getByRole("checkbox", { name: /the PDF also says 42 EUR\/h/ })).toBeVisible();
  });

  it("keeps ended work apart, with its orders but without new ones", () => {
    renderSection([{ ...row, ended: true, memberName: "Volt Kolléga" }]);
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
