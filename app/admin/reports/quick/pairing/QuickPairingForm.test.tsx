import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { StrictMode } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import type { QuickPairing } from "@/src/server/quick";
import { fetchQuickCostTypesAction } from "../actions";
import { QuickPairingForm } from "./QuickPairingForm";

vi.mock("../actions", () => ({
  fetchQuickCostTypesAction: vi.fn(),
  saveQuickPairingAction: vi.fn(),
}));

const pairing: QuickPairing = {
  ...{ isConfigured: true, costTypesSyncedAt: null, costTypes: [] },
  ...{ salaryCostTypeId: null, internalCostTypeId: null },
  ...{ projects: [], members: [], partners: [], partnersError: null },
};

const show = (changes: Partial<QuickPairing> = {}) =>
  render(
    <StrictMode>
      <NextIntlClientProvider locale="en" messages={en}>
        <QuickPairingForm pairing={{ ...pairing, ...changes }} timezone="Europe/Budapest" />
      </NextIntlClientProvider>
    </StrictMode>,
  );
const again = () => screen.getByRole("button", { name: "Fetch again" });

beforeEach(() => {
  vi.mocked(fetchQuickCostTypesAction)
    .mockReset()
    .mockResolvedValue({ status: "success", message: "Fetched." });
});

it("fetches the cost types once when the page opens, without a message", async () => {
  const { rerender } = show();
  await waitFor(() => expect(again()).toBeEnabled());
  rerender(
    <StrictMode>
      <NextIntlClientProvider locale="en" messages={en}>
        <QuickPairingForm
          pairing={{ ...pairing, costTypesSyncedAt: "2026-12-25T10:00:00.000Z" }}
          timezone="Europe/Budapest"
        />
      </NextIntlClientProvider>
    </StrictMode>,
  );
  expect(fetchQuickCostTypesAction).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Fetched.")).not.toBeInTheDocument();
});

it("says what went wrong, and can be asked again", async () => {
  vi.mocked(fetchQuickCostTypesAction).mockResolvedValueOnce({
    ...{ status: "error", message: "QUiCK does not answer." },
  });
  show();
  expect(await screen.findByText("QUiCK does not answer.")).toBeVisible();
  await userEvent.click(again());
  expect(await screen.findByText("Fetched.")).toBeVisible();
});

it("says only once that QUiCK is down", async () => {
  const message = en.QuickSplit.quickErrors.unavailable;
  vi.mocked(fetchQuickCostTypesAction).mockResolvedValue({ status: "error", message });
  show({ partners: null, partnersError: "unavailable" });
  await waitFor(() => expect(again()).toBeEnabled());
  expect(screen.getAllByText(message, { exact: false })).toHaveLength(1);
});

it("keeps the page when the connection is lost", async () => {
  vi.mocked(fetchQuickCostTypesAction).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  show();
  expect(await screen.findByText(en.QuickSplit.pairing.errors.failed)).toBeVisible();
});

it("asks nothing of QUiCK without a connection", () => {
  show({ isConfigured: false, partners: null, partnersError: "not_configured" });
  expect(fetchQuickCostTypesAction).not.toHaveBeenCalled();
});
