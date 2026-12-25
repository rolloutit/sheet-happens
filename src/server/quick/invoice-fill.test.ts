import { describe, expect, it } from "vitest";

import type { QuickExpenseDetail, QuickExpenseLine } from "./client";
import { hasNoAmount, planDays, rateDayOf, withAmounts } from "./invoice-fill";

const line = (rest: Partial<QuickExpenseLine> = {}): QuickExpenseLine => ({
  ...{ id: 1, costTypeId: 7, netCents: null, vatCents: null, vatId: 60, vatPercent: 0 },
  ...{ tagIds: [], ...rest },
});
const item = (rest: Partial<QuickExpenseDetail> = {}): QuickExpenseDetail => ({
  ...{ id: 31, partnerId: 5, invoiceNumber: "E-7", currencyCode: "EUR", isExcluded: false },
  ...{ partnerName: null, filename: null, isEditable: true, paymentMethod: null, tagIds: [] },
  ...{ issuedOn: null, fulfilledOn: null, dueOn: null, exchangedOn: null },
  ...{ lines: [line(), line({ id: 2, costTypeId: 8 })], ...rest },
});
const wanted = (currencyCode = "EUR", cents = [80_000, 20_050]) => ({
  ...{ partnerId: 5, invoiceNumber: "E-7", currencyCode },
  shares: cents.map((own, index) => ({ quickId: 7 + index, cents: own })),
});
const amounts = ({ lines }: QuickExpenseDetail) =>
  lines.map(({ netCents, vatCents }) => [netCents, vatCents]);
const missing = expect.objectContaining({ code: "details_missing" });

describe("the amounts QUiCK did not read", () => {
  it("are the accepted ones, with the VAT rate of the item", () => {
    expect(amounts(withAmounts(item(), wanted(), "Total: 1,000.50 EUR"))).toEqual([
      ...[
        [100_050, 0],
        [0, 0],
      ],
    ]);
    const hungarian = item({ currencyCode: "HUF", lines: [line({ vatId: 27, vatPercent: 27 })] });
    const text = "Nettó 1 000 Ft, bruttó 1 270 Ft";
    // Forints are invoiced without fillér.
    expect(amounts(withAmounts(hungarian, wanted("HUF", [60_010, 40_020]), text))).toEqual([
      [100_000, 27_000],
    ]);
  });

  it.each([
    ["the invoice has VAT, and the item has none", item(), "Net 1,000.50, total 1,210.61 EUR"],
    [
      "the invoice has no VAT, and the item has some",
      item({ lines: [line({ vatPercent: 27 })] }),
      "Total: 1,000.50 EUR",
    ],
    ["the amount is not on the invoice", item(), "Total: 900.00 EUR"],
    ["the file could not be read", item(), ""],
    ["the item has no line", item({ lines: [] }), "Total: 1,000.50 EUR"],
    ["it has no rate", item({ lines: [line({ vatId: null, vatPercent: null })] }), "1,000.50"],
    ["it has two rates", item({ lines: [line(), line({ vatId: 61 })] }), "Total: 1,000.50 EUR"],
    ["it has no currency", item({ currencyCode: null }), "Total: 1,000.50 EUR"],
  ])("are left to a person when %s", (_what, expense, text) => {
    expect(() => withAmounts(expense, wanted(), text)).toThrow(missing);
  });

  it("are not missing when a part of them is there", () => {
    expect(hasNoAmount(item())).toBe(true);
    expect(hasNoAmount(item({ lines: [line({ netCents: 0 }), line()] }))).toBe(true);
    expect(hasNoAmount(item({ lines: [line({ netCents: 5 }), line()] }))).toBe(false);
  });
});

describe("the days QUiCK did not read", () => {
  const days = { issuedOn: "2026-11-05", performedOn: "2026-10-31", dueOn: null };

  it("are filled in where the item has none", () => {
    expect(planDays(item(), days)).toEqual({
      ...{ created_at: "2026-11-05T12:00:00Z", fulfilled_at: "2026-10-31T12:00:00Z" },
    });
    expect(planDays(item({ issuedOn: "2026-11-04", fulfilledOn: "2026-10-30" }), days)).toEqual({});
  });
});

describe("the day of the exchange rate", () => {
  const today = "2026-11-10";

  it("is that of the work, and today when that is still to come", () => {
    expect(rateDayOf(item(), "2026-10-31", today)).toBe("2026-10-31");
    expect(rateDayOf(item({ fulfilledOn: "2026-10-30" }), "2026-10-31", today)).toBe("2026-10-30");
    expect(rateDayOf(item(), "2026-11-19", today)).toBe(today);
  });

  it("is not needed in forints, when it has one, or while the day is not known", () => {
    expect(rateDayOf(item({ currencyCode: "HUF" }), "2026-10-31", today)).toBeNull();
    expect(rateDayOf(item({ exchangedOn: "2026-10-31" }), "2026-10-31", today)).toBeNull();
    expect(rateDayOf(item(), null, today)).toBeNull();
  });
});
