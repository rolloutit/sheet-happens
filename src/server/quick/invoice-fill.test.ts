import { describe, expect, it } from "vitest";

import type { InvoiceDays } from "@/src/server/invoices/invoice-dates";

import type { QuickExpenseDetail, QuickExpenseLine } from "./client";
import { hasNoAmount, planDays, rateDayOf, withAmounts } from "./invoice-fill";

const line = (rest: Partial<QuickExpenseLine> = {}): QuickExpenseLine => ({
  ...{ id: 1, costTypeId: 7, netCents: null, vatCents: null, vatId: 60, vatPercent: 0 },
  ...{ tagIds: [], ...rest },
});
const item = (rest: Partial<QuickExpenseDetail> = {}): QuickExpenseDetail => ({
  ...{ id: 31, partnerId: 5, invoiceNumber: "E-7", currencyCode: "EUR", isExcluded: false },
  ...{ partnerName: null, filename: null, isEditable: true, paymentMethod: null, tagIds: [] },
  ...{ issuedOn: null, fulfilledOn: null, dueOn: null, hasExchangeRate: false },
  ...{ lines: [line(), line({ id: 2, costTypeId: 8 })], ...rest },
});
const wanted = (currencyCode = "EUR", cents = [80_000, 20_050], roundingCents = 0) => ({
  ...{ partnerId: 5, invoiceNumber: "E-7", currencyCode, roundingCents },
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

  it("are those of the invoice when it rounds in another place", () => {
    const near = wanted("EUR", [80_000, 20_050], 10);
    expect(amounts(withAmounts(item(), near, "8.1  1000.42 \nTotal: 1000.42 EUR"))[0]).toEqual([
      ...[100_042, 0],
    ]);
    const withVat = item({ lines: [line({ vatId: 27, vatPercent: 27 })] });
    expect(amounts(withAmounts(withVat, near, "Net 1,000.42, total 1,270.53 EUR"))).toEqual([
      [100_042, 27_011],
    ]);
    // The approved amount is taken when it is there, whatever stands next to it.
    const both = "Total 1,000.50 EUR, to pay 1,000.45 EUR";
    expect(amounts(withAmounts(item(), near, both))[0]).toEqual([100_050, 0]);
    const forints = wanted("HUF", [60_000_00, 40_000_00], 70_00);
    const text = "Nettó 99 950 Ft";
    expect(amounts(withAmounts(item({ currencyCode: "HUF" }), forints, text))[0]).toEqual([
      ...[99_950_00, 0],
    ]);
  });

  it.each([
    ["is farther than rounding goes", item(), "Total: 1,000.39 EUR"],
    ["could be one of two", item(), "Total: 1,000.42 EUR, paid: 1,000.45 EUR"],
    ["has VAT, and the item has none", item(), "Net 1,000.42, total 1,210.51 EUR"],
    [
      "is only near by its total",
      item({ lines: [line({ vatId: 27, vatPercent: 27 })] }),
      "Net 1,000.50, total 1,270.65 EUR",
    ],
  ])("are left to a person when the one on the invoice %s", (_what, expense, text) => {
    const near = wanted("EUR", [80_000, 20_050], 10);
    expect(() => withAmounts(expense, near, text)).toThrow(missing);
  });

  it("are not missing when a part of them is there", () => {
    expect(hasNoAmount(item())).toBe(true);
    expect(hasNoAmount(item({ lines: [line({ netCents: 0 }), line()] }))).toBe(true);
    expect(hasNoAmount(item({ lines: [line({ netCents: 5 }), line()] }))).toBe(false);
  });
});

describe("the days QUiCK did not read", () => {
  const days = {
    ...{ issuedOn: "2026-11-05", performedOn: "2026-10-31", dueOn: null, hasNoTerm: false },
    isPerformanceSaid: false,
  };

  it("are filled in where the item has none", () => {
    expect(planDays(item(), days)).toEqual({
      ...{ created_at: "2026-11-05T12:00:00Z", fulfilled_at: "2026-10-31T12:00:00Z" },
    });
    expect(planDays(item({ issuedOn: "2026-11-04", fulfilledOn: "2026-10-30" }), days)).toEqual({});
  });

  it("are due 15 days after the issue when the invoice does not say when to pay", () => {
    const due = (own: Partial<QuickExpenseDetail>, rest: Partial<InvoiceDays> = {}) =>
      planDays(item(own), { ...days, hasNoTerm: true, ...rest }).due_at;
    expect(due({})).toBe("2026-11-20T12:00:00Z");
    expect(due({ issuedOn: "2026-11-05" })).toBe("2026-11-20T12:00:00Z");
    // One of the two days of issue is wrong.
    expect(due({ issuedOn: "2026-05-11" })).toBeUndefined();
    expect(due({ dueOn: "2026-11-10" })).toBeUndefined();
    expect(due({}, { issuedOn: null })).toBeUndefined();
    expect(due({ issuedOn: "2026-05-11" }, { issuedOn: null })).toBeUndefined();
    expect(due({}, { hasNoTerm: false })).toBeUndefined();
  });
});

describe("the days QUiCK misread", () => {
  const says = (rest: Partial<InvoiceDays> = {}): InvoiceDays => ({
    ...{ issuedOn: "2026-11-05", performedOn: "2026-10-31", isPerformanceSaid: false },
    ...{ dueOn: "2026-11-12", hasNoTerm: false, ...rest },
  });
  /** What is written: the day of issue, that of the work, and the due date. */
  const written = (
    there: [issuedOn: string | null, fulfilledOn: string | null, dueOn: string | null],
    days: InvoiceDays,
    correct: Parameters<typeof planDays>[2] = { since: "2026-10-01", uploadedOn: "2026-11-06" },
  ) => {
    const [issuedOn, fulfilledOn, dueOn] = there;
    const change = planDays(item({ issuedOn, fulfilledOn, dueOn }), days, correct);
    return [change.created_at, change.fulfilled_at, change.due_at].map(
      (day) => day?.slice(0, 10) ?? null,
    );
  };

  it("give way to what the invoice says", () => {
    // The due date with the day and the month swapped, as all three.
    expect(written(["2026-12-11", "2026-12-11", "2026-12-11"], says())).toEqual([
      ...["2026-11-05", "2026-10-31", "2026-11-12"],
    ]);
    // The due date itself, as all three.
    expect(written(["2026-11-12", "2026-11-12", "2026-11-12"], says())).toEqual([
      ...["2026-11-05", "2026-10-31", null],
    ]);
    const said = says({ performedOn: "2026-10-30", isPerformanceSaid: true });
    expect(written(["2026-11-05", "2026-10-31", "2026-11-12"], said)).toEqual([
      ...[null, "2026-10-30", null],
    ]);
  });

  it("stay when the invoice does not say another one and they can be right", () => {
    expect(written(["2026-11-05", "2026-11-12", "2026-11-12"], says())).toEqual([null, null, null]);
    expect(written(["2026-11-05", "2026-10-15", "2026-11-12"], says())).toEqual([null, null, null]);
    const unclear = says({ issuedOn: null, performedOn: null, dueOn: null });
    expect(written(["2026-05-11", "2026-05-11", "2026-05-11"], unclear)).toEqual([
      ...[null, null, null],
    ]);
    const noTerm = says({ dueOn: null, hasNoTerm: true });
    expect(written(["2026-11-05", "2026-10-31", "2026-11-30"], noTerm)).toEqual([null, null, null]);
  });

  it("are replaced when they cannot be right", () => {
    expect(written(["2026-11-05", "2026-09-30", "2026-11-12"], says())[1]).toBe("2026-10-31");
    expect(written(["2026-11-05", "2026-11-13", "2026-11-12"], says())[1]).toBe("2026-10-31");
    const noTerm = says({ dueOn: null, hasNoTerm: true });
    expect(written(["2026-05-11", "2026-10-31", "2026-05-11"], noTerm)).toEqual([
      ...["2026-11-05", null, "2026-11-20"],
    ]);
    expect(written(["2026-11-05", "2026-10-31", "2026-05-11"], noTerm)[2]).toBe("2026-11-20");
    // Without a term that is understood there is nothing better.
    expect(written(["2026-05-11", null, "2026-05-11"], says({ dueOn: null }))[2]).toBeNull();
  });

  it("are not taken from the only day on the invoice", () => {
    const only: Parameters<typeof written>[0] = ["2026-11-05", "2026-11-05", "2026-11-05"];
    expect(written(only, says({ dueOn: null, hasNoTerm: true }))).toEqual([
      ...[null, "2026-10-31", "2026-11-20"],
    ]);
    expect(written(only, says({ dueOn: null }))).toEqual([null, "2026-10-31", null]);
    const said = says({ performedOn: "2026-11-05", isPerformanceSaid: true, dueOn: "2026-11-05" });
    expect(written(only, said)).toEqual([null, null, null]);
  });

  it("stay when they may be somebody's decision", () => {
    const misread: Parameters<typeof written>[0] = ["2026-12-11", "2026-12-11", "2026-12-11"];
    expect(written(misread, says(), null)).toEqual([null, null, null]);
  });
});

describe("the day of the exchange rate", () => {
  it("is that of the work, first of all as it stands in QUiCK", () => {
    expect(rateDayOf(item(), "2026-10-31")).toBe("2026-10-31");
    expect(rateDayOf(item({ fulfilledOn: "2026-10-30" }), "2026-10-31")).toBe("2026-10-30");
  });

  it("is not needed in forints, when it has one, or while the day is not known", () => {
    expect(rateDayOf(item({ currencyCode: "HUF" }), "2026-10-31")).toBeNull();
    expect(rateDayOf(item({ hasExchangeRate: true }), "2026-10-31")).toBeNull();
    expect(rateDayOf(item(), null)).toBeNull();
  });
});
