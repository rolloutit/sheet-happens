import { describe, expect, it } from "vitest";

import type { QuickExpenseDetail, QuickExpenseLine, QuickPayslipItem } from "./client";
import { initialsOf, isDone, pickPayslipItem, planPayslipChange } from "./payslip-item";

const line = (rest: Partial<QuickExpenseLine> = {}): QuickExpenseLine => ({
  ...{
    id: 1,
    costTypeId: 7,
    netCents: 90_000_000,
    vatCents: 0,
    vatId: 60,
    vatPercent: 0,
    tagIds: [],
  },
  ...rest,
});
const item = (rest: Partial<QuickExpenseDetail> = {}): QuickExpenseDetail => ({
  ...{ id: 31, partnerId: 5, invoiceNumber: "AE2611", currencyCode: "HUF", isExcluded: false },
  ...{ partnerName: null, filename: null, issuedOn: null, hasExchangeRate: false },
  ...{ isEditable: true, fulfilledOn: "2026-11-30", dueOn: "2026-12-10" },
  ...{ paymentMethod: "transfer", tagIds: [], lines: [line()], ...rest },
});
const wanted = {
  ...{ partnerId: 5, month: "2026-11", currencyCode: "HUF" },
  shares: [
    { quickId: 7, cents: 60_000_000 },
    { quickId: 8, cents: 30_000_000 },
  ],
};
const template = { invoiceNumber: "AE2611", currencyId: 1, vatId: 60, tagIds: [3] };
const ours = { isOwnUpload: true, uploadedMsAgo: 60 * 60_000 };
const theirs = { isOwnUpload: false, uploadedMsAgo: Infinity };
/** Uploaded, and nobody has touched it since. */
const none = { partnerId: null, invoiceNumber: "" };
const code = (work: () => unknown) => {
  try {
    work();
    return null;
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

it.each([
  ["Anna", "Example", "EA"],
  ["Anna Éva", "Kovács-Minta", "KMA"],
  ["Ödön", "Dr. Őri", "ŐÖ"],
])("makes the initials of %s %s", (firstName, lastName, initials) => {
  expect(initialsOf({ firstName, lastName })).toBe(initials);
});

describe("finding the item of a payslip", () => {
  const remote = (rest: Partial<QuickPayslipItem>): QuickPayslipItem => ({
    ...{ id: 31, partnerId: 5, invoiceNumber: "AE2611", isExcluded: false, filename: "" },
    ...{ netCents: 90_000_000, currency: null, zeroVatId: null, tagIds: [], ...rest },
  });
  const pick = (...items: Partial<QuickPayslipItem>[]) =>
    pickPayslipItem(items.map(remote), {
      ...{ partnerId: 5, month: "2026-11", grossCents: 90_000_000, initials: "AE" },
      memberName: "Example Anna",
      others: [{ memberName: "Example Bence", partnerId: 6 }],
      ownUploadIds: new Set([99]),
    });

  it("takes the one under the partner, also with other initials, and an excluded one last", () => {
    expect(pick({}, { id: 32, partnerId: 6 }, { id: 33, invoiceNumber: "SZÉP2611" })).toBe(31);
    expect(pick({ invoiceNumber: "ae 2611" })).toBe(31);
    expect(pick({ isExcluded: true })).toBe(31);
    expect(pick({ isExcluded: true }, { id: 32 })).toBe(32);
    expect(code(() => pick({}, { id: 32 }))).toBe("several_items");
  });

  it.each([
    ["an item of the partner without a number", { invoiceNumber: "" }],
    ["the number without a partner", { partnerId: null }],
    ["the same under a partner nobody is paired with", { partnerId: 7 }],
    ["a file of that name", { ...none, filename: "Example_Anna-2.pdf" }],
    ["a payslip of nobody known", { ...none, filename: "Bérjegyzék_11.pdf" }],
  ])("asks a person about %s", (_name, rest) => {
    expect(code(() => pick(rest))).toBe("details_differ");
  });

  it.each([
    ["another month", { invoiceNumber: "AE2610" }],
    ["somebody else with the same initials", { partnerId: 6 }],
    ["an unpaired partner with another amount", { partnerId: 7, netCents: 1 }],
    ["the payslip of somebody else", { ...none, filename: "Example_Bence_Berjegyzek.pdf" }],
    ["our own upload for somebody else", { ...none, id: 99, filename: "Berjegyzek.pdf" }],
    ["an invoice nobody has completed", { ...none, filename: "invoice.pdf" }],
  ])("is not held up by %s", (_name, rest) => {
    expect(pick(rest)).toBeNull();
  });
});
describe("what is changed on the item of a payslip", () => {
  it("divides one somebody else entered, and touches nothing else", () => {
    expect(planPayslipChange(item({ dueOn: "2026-12-05" }), wanted, template, theirs)).toEqual({
      assignments: [
        {
          ...{ id: 1, expense_type: 7, net_amount: "600000.00", vat_amount: "0.00" },
          ...{ gross_amount: "600000.00", vat: 60 },
        },
        {
          ...{ expense_type: 8, net_amount: "300000.00", vat_amount: "0.00" },
          ...{ gross_amount: "300000.00", vat: 60 },
        },
      ],
    });
  });

  it("changes nothing that is right already", () => {
    const done = item({
      lines: [line({ netCents: 60_000_000 }), line({ id: 2, costTypeId: 8, netCents: 30_000_000 })],
    });
    expect(planPayslipChange(done, wanted, template, theirs)).toBeNull();
    expect(isDone(done, wanted)).toBe(true);
    expect(isDone({ ...done, partnerId: 6 }, wanted)).toBe(false);
    expect(isDone({ ...done, invoiceNumber: "" }, wanted)).toBe(false);
  });

  it("corrects everything on our own upload", () => {
    const read = item({
      ...{ partnerId: null, invoiceNumber: "123/A", currencyCode: null },
      ...{ fulfilledOn: "2026-12-01", dueOn: null, paymentMethod: "cash" },
      lines: [line({ netCents: 59_850_000, vatCents: 100 })],
    });
    expect(planPayslipChange(read, wanted, template, ours)).toMatchObject({
      ...{ partner: 5, invoice_number: "AE2611", currency: 1, payment_method: "transfer" },
      ...{ fulfilled_at: "2026-11-30T12:00:00Z", due_at: "2026-12-10T12:00:00Z", tags: [3] },
      assignments: [{ net_amount: "600000.00" }, { net_amount: "300000.00" }],
    });
  });

  it("waits for our upload to be read, but not forever", () => {
    const unread = item({ lines: [line({ netCents: null, vatCents: null })] });
    const plan = (uploadedMsAgo: number) => () =>
      planPayslipChange(unread, wanted, template, { isOwnUpload: true, uploadedMsAgo });
    expect(code(plan(60_000))).toBe("not_read_yet");
    expect(plan(30 * 60_000)()).toHaveProperty("assignments");
  });

  it.each([
    ["amount_differs", item({ lines: [line({ netCents: 80_000_000 })] })],
    ["amount_differs", item({ lines: [line({ vatCents: 100 })] })],
    ["amount_differs", item({ currencyCode: "EUR" })],
    ["details_differ", item({ partnerId: 6 })],
    ["details_differ", item({ invoiceNumber: "E-7" })],
    ["not_read_yet", item({ isEditable: false, lines: [line({ netCents: null })] })],
  ])("leaves what somebody else entered alone: %s", (expected, expense) => {
    expect(code(() => planPayslipChange(expense, wanted, template, theirs))).toBe(expected);
  });

  it("does not write an amount in a currency it cannot name", () => {
    const unknown = { ...template, currencyId: null };
    expect(code(() => planPayslipChange(item({ currencyCode: null }), wanted, unknown, ours))).toBe(
      "amount_differs",
    );
  });
});
