import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import { saveExchangeRatesAction } from "./actions";
import { MarginSettings } from "./MarginSettings";

vi.mock("./actions", () => ({
  removeEmployerContributionAction: vi.fn(),
  saveExchangeRatesAction: vi.fn(async () => ({ status: "success", message: "Saved." })),
  setEmployerContributionAction: vi.fn(),
}));

it("saves only the exchange rates that were typed", async () => {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MarginSettings
        contributions={[]}
        defaultMonth="2026-10"
        exchangeRates={[
          { month: "2026-10", currencyCode: "EUR", hufRate: null },
          { month: "2026-11", currencyCode: "EUR", hufRate: null },
          { month: "2026-12", currencyCode: "EUR", hufRate: "400" },
        ]}
      />
    </NextIntlClientProvider>,
  );
  await user.type(screen.getByRole("textbox", { name: "EUR, November 2026" }), "401,5");
  await user.click(screen.getByRole("button", { name: "Save exchange rates" }));

  // Another admin may have entered October since this page was opened.
  expect(saveExchangeRatesAction).toHaveBeenCalledWith([
    { month: "2026-11", currencyCode: "EUR", hufRate: "401.5" },
  ]);
  expect(await screen.findByText("Saved.")).toBeVisible();
});
