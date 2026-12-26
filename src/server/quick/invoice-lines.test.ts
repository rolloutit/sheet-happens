import { describe, expect, it } from "vitest";

import type { QuickExpenseDetail, QuickExpenseLine } from "./client";
import {
  isDividedLike,
  planInvoiceChange,
  roundingOf,
  type InvoiceShare,
  type SubmittedHours,
} from "./invoice-lines";

const line = (rest: Partial<QuickExpenseLine> = {}): QuickExpenseLine => ({
  ...{
    id: 1,
    costTypeId: 7,
    netCents: 300_000,
    vatCents: 81_000,
    vatId: 27,
    vatPercent: 27,
    tagIds: [3],
  },
  ...rest,
});
const item = (lines: QuickExpenseLine[], rest: Partial<QuickExpenseDetail> = {}) => ({
  ...{ id: 31, partnerId: 5, invoiceNumber: "E-7", currencyCode: "HUF" },
  ...{ partnerName: null, filename: null },
  ...{ isExcluded: false, isEditable: true, fulfilledOn: null, dueOn: null },
  ...{ issuedOn: null, hasExchangeRate: false },
  ...{ paymentMethod: null, tagIds: [], lines, ...rest },
});
const plan = (
  expense: QuickExpenseDetail,
  shares: InvoiceShare[],
  currencyCode = "HUF",
  roundingCents = 0,
) =>
  planInvoiceChange(expense, {
    ...{ partnerId: 5, invoiceNumber: "E-7", currencyCode, shares, roundingCents },
  });
const code = (work: () => unknown) => {
  try {
    work();
    return null;
  } catch (error) {
    return (error as { code: string }).code;
  }
};
const half = [
  { quickId: 7, cents: 150_000 },
  { quickId: 8, cents: 150_000 },
];

describe("dividing an invoice in QUiCK", () => {
  it("divides the net and the VAT, keeps the line that is there, and copies its tags", () => {
    expect(plan(item([line()]), half)).toEqual({
      assignments: [
        {
          ...{ id: 1, expense_type: 7, vat: 27 },
          ...{ net_amount: "1500.00", vat_amount: "405.00", gross_amount: "1905.00" },
        },
        {
          ...{ tags: [3], expense_type: 8, vat: 27 },
          ...{ net_amount: "1500.00", vat_amount: "405.00", gross_amount: "1905.00" },
        },
      ],
    });
  });

  it("takes an amount that was entered on one line and left empty on the other", () => {
    const empty = line({ id: 2, costTypeId: 8, netCents: null, vatCents: null });
    expect(plan(item([line(), empty]), half)!.assignments).toMatchObject([
      { id: 1, expense_type: 7, net_amount: "1500.00", vat_amount: "405.00" },
      { id: 2, expense_type: 8, net_amount: "1500.00", vat_amount: "405.00" },
    ]);
  });

  it.each([
    ["HUF", 100_000_100, 27_000_000],
    ["EUR", 100_001, 27_001],
  ])("adds up to the totals of the item in %s", (currencyCode, net, vat) => {
    const expense = item([line({ netCents: net, vatCents: vat })], { currencyCode });
    const third = Math.round(net / 3);
    const shares = [
      { quickId: 7, cents: third },
      { quickId: 8, cents: third },
      { quickId: 9, cents: net - 2 * third },
    ];
    const lines = plan(expense, shares, currencyCode)!.assignments!;
    const total = (key: "net_amount" | "vat_amount" | "gross_amount") =>
      lines.reduce((sum, part) => sum + Math.round(Number(part[key]) * 100), 0);
    expect([total("net_amount"), total("vat_amount")]).toEqual([net, vat]);
    expect(total("gross_amount")).toBe(net + vat);
    if (currencyCode === "HUF") {
      for (const { net_amount } of lines) expect(net_amount).toMatch(/\.00$/);
    }
  });

  it("changes nothing when it is divided like this already", () => {
    const lines = [line({ netCents: 149_950 }), line({ id: 2, costTypeId: 8, netCents: 150_050 })];
    expect(plan(item(lines), half)).toBeNull();
    expect(isDividedLike(item(lines), half)).toBe(true);
    expect(isDividedLike(item(lines), [{ quickId: null, cents: 300_000 }])).toBe(false);
  });

  it("uses up the lines that are there, and leaves out the ones that are too many", () => {
    const lines = [
      line({ id: 1, costTypeId: null, netCents: 100_000 }),
      line({ id: 2, costTypeId: 8, netCents: 100_000 }),
      line({ id: 3, costTypeId: 9, netCents: 100_000 }),
    ];
    const change = plan(item(lines), half)!.assignments!;
    expect(change.map(({ id, expense_type }) => [id, expense_type])).toEqual([
      [1, 7],
      [2, 8],
    ]);
  });

  it("fills in the partner and the number only where QUiCK has none", () => {
    const shares = [{ quickId: 7, cents: 300_000 }];
    expect(plan(item([line()]), shares)).toBeNull();
    expect(plan(item([line()], { partnerId: null, invoiceNumber: " " }), shares)).toEqual({
      ...{ partner: 5, invoice_number: "E-7" },
    });
  });

  it("leaves to a person what is not clear", () => {
    const shares = [{ quickId: 8, cents: 300_000 }];
    const refused = (expense: QuickExpenseDetail) => code(() => plan(expense, shares));
    expect(refused(item([]))).toBe("not_read_yet");
    expect(refused(item([line({ netCents: null })]))).toBe("not_read_yet");
    expect(refused(item([line({ netCents: 0 })]))).toBe("not_read_yet");
    // A part of the amount is not enough, wherever it stands.
    const empty = line({ id: 2, netCents: null, vatCents: null });
    expect(refused(item([line({ netCents: 100_000 }), empty]))).toBe("amount_differs");
    expect(refused(item([line()], { partnerId: 6 }))).toBe("details_differ");
    expect(refused(item([line()], { invoiceNumber: "E-8" }))).toBe("details_differ");
    expect(refused(item([line()], { currencyCode: "EUR" }))).toBe("amount_differs");
    expect(refused(item([line({ netCents: 299_800 })]))).toBe("amount_differs");
    const twoRates = [line({ netCents: 200_000 }), line({ id: 2, netCents: 100_000, vatId: 5 })];
    expect(refused(item(twoRates))).toBe("mixed_vat");
    // A forint of rounding is not another amount.
    expect(refused(item([line({ netCents: 299_900 })]))).toBeNull();
  });
});

describe("an invoice that rounds in another place", () => {
  const hours = (rest: Partial<SubmittedHours> = {}): SubmittedHours => ({
    ...{ entries: 1, minutes: 60, hourlyRateCents: 2_000, cents: 2_000, ...rest },
  });

  it("may be off by what two decimals of the hours leave out", () => {
    // 65 minutes are 1.08 hours there, so 21.60 in place of 21.67.
    expect(roundingOf([hours({ minutes: 65, cents: 2_167 })], "EUR")).toBeGreaterThanOrEqual(7);
    // Cut off instead of rounded: 1.13 for 68 minutes.
    expect(roundingOf([hours({ minutes: 68, cents: 2_267 })], "EUR")).toBeGreaterThanOrEqual(7);
    // Hours that have two decimals are the same on both.
    expect(roundingOf([hours({ minutes: 63, cents: 2_100 })], "EUR")).toBe(1);
    expect(roundingOf([hours()], "HUF")).toBe(50);
  });

  it("may be off by the cents of the entries, and by no other difference", () => {
    // Three entries of 20 minutes, 6.67 each.
    expect(roundingOf([hours({ entries: 3, cents: 2_001 })], "EUR")).toBe(2);
    expect(roundingOf([hours({ entries: 3, cents: 900 })], "EUR")).toBe(2);
  });

  it("keeps its own total, which is divided by the hours", () => {
    const shares = [
      { quickId: 7, cents: 90_000 },
      { quickId: 8, cents: 10_000 },
    ];
    const lines = [line({ netCents: 99_990, vatCents: 0 })];
    const expense = item(lines, { currencyCode: "EUR" });
    expect(plan(expense, shares, "EUR", 10)!.assignments).toMatchObject([
      { expense_type: 7, net_amount: "899.91" },
      { expense_type: 8, net_amount: "99.99" },
    ]);
    expect(code(() => plan(expense, shares, "EUR", 9))).toBe("amount_differs");
  });

  it("is divided already when its parts are off by no more than its total", () => {
    const shares = [{ quickId: 7, cents: 200_000_00 }];
    const expense = item([line({ netCents: 199_940_00 })]);
    expect(plan(expense, shares, "HUF", 60_00)).toBeNull();
    expect(isDividedLike(expense, shares, 60_00)).toBe(true);
    expect(isDividedLike(expense, shares)).toBe(false);
  });
});
