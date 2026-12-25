import { describe, expect, it } from "vitest";

import { ratesHref, ratesTabs, readRatesTab } from "./rates-tabs";

describe("rates tabs", () => {
  it("reads back every tab it links to", () => {
    for (const tab of ratesTabs) {
      const { searchParams } = new URL(ratesHref(tab), "http://localhost");
      expect(readRatesTab(searchParams.get("tab") ?? undefined)).toBe(tab);
    }
  });

  it("opens the hourly rates without a tab, or with one it does not know", () => {
    for (const value of [undefined, "", "payroll", ["orders", "salaries"]]) {
      expect(readRatesTab(value)).toBe("hourly-rates");
    }
  });

  it("keeps the filters of the list in the link", () => {
    expect(ratesHref("client-rates", { clientRates: "missing", since: "2026-10" })).toBe(
      "/admin/rates?tab=client-rates&clientRates=missing&since=2026-10",
    );
  });
});
