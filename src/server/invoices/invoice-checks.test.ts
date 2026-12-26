import { describe, expect, it } from "vitest";

import { UNSURE_NUMBER } from "@/src/server/search/files/ocr";

import { checkInvoiceText } from "./invoice-checks";
import { invoiceNumberKey } from "./invoice-number";

const buyer = {
  name: "Példa Fővállalkozó Kft.",
  address: "1000 Mintaváros, Fő út 1. 2. em. 3.",
  taxNumber: "10000001-2-41",
};
const seller = {
  name: "Fűtő Győző e.v.",
  address: "2000 Próbafalva, Kőris utca 22.",
  taxNumber: "20000002-1-13",
};
const expected = {
  buyer,
  seller,
  invoiceNumber: "FGY-2026/11",
  amount: "700000",
  currencyCode: "HUF",
  period: { start: "2026-10-01", end: "2026-10-31" },
  totalMinutes: 70 * 60,
  hours: [{ projectId: "a", minutes: 70 * 60, hourlyRate: "10000" }],
};

const INVOICE = `SZÁMLA
Számlaszám: FGY-2026/11
Eladó: Fűtő Győző egyéni vállalkozó
2000 Próbafalva, Kőris u. 22.
Adószám: 20000002-1-13
Vevő: PÉLDA FŐVÁLLALKOZÓ
Korlátolt Felelősségű Társaság
1000 Mintaváros Fő út 1.
Adószám: 10000001-2-41
Számla kelte: 2026.11.05. Teljesítés: 2026.10.31. Fizetési határidő: 2026.11.13.
Szoftverfejlesztés 70 óra 10 000 700 000 27% 189 000 889 000
Nettó összesen: 700\u00a0000,00 Ft
Fizetendő: 889 000 Ft`;

const found = { name: "found", address: "found", taxNumber: "found" };
const checks = (text: string, changes: Partial<typeof expected> = {}) =>
  checkInvoiceText(text, { ...expected, ...changes });

describe("checkInvoiceText", () => {
  it("does not take a bank account number for the invoice number", () => {
    const account = "11111111-11111111-11111111";
    const { invoiceNumber } = checks(`${INVOICE}\n${account}`, { invoiceNumber: account });
    expect(invoiceNumber).toBe("missing");
  });

  it("finds both parties, the number and the net amount", () => {
    expect(checks(INVOICE)).toEqual({
      buyer: found,
      seller: found,
      invoiceNumber: "found",
      amount: "found",
      issueDate: "found",
      performanceDate: "found",
      service: "found",
      hours: "found",
      hourlyRate: "found",
      isLumpSum: false,
    });
  });

  it("notices an invoice made out to somebody else", () => {
    const other = INVOICE.replace("PÉLDA FŐVÁLLALKOZÓ", "MÁSIK CÉG")
      .replace("1000 Mintaváros Fő út 1.", "3000 Máshol, Kis utca 5.")
      .replace("10000001-2-41", "30000003-2-41");

    expect(checks(other)).toMatchObject({
      buyer: { name: "missing", address: "missing", taxNumber: "missing" },
      seller: found,
    });
  });

  it("says unknown, not missing, where the app has nothing to compare with", () => {
    const blank = { name: null, address: " ", taxNumber: null };

    expect(checks(INVOICE, { seller: blank as unknown as typeof seller }).seller).toEqual({
      name: "unknown",
      address: "unknown",
      taxNumber: "unknown",
    });
  });

  it.each([
    ["10000001-2-41", true],
    ["HU10000001", true],
    ["10000001241", true],
    ["10000001-2-13", true],
    ["100000012", false],
    ["910000001-2-41", false],
  ])("reads the Hungarian tax number in %s", (text, isThere) => {
    expect(checks(text).buyer.taxNumber).toBe(isThere ? "found" : "missing");
  });

  it("compares a foreign tax number as a whole", () => {
    expect(checks("USt", { seller: { ...seller, taxNumber: "-" } }).seller.taxNumber).toBe(
      "missing",
    );
    const foreign = { ...seller, taxNumber: "DE 123 456 789" };

    expect(checks("USt-IdNr.: DE123456789", { seller: foreign }).seller.taxNumber).toBe("found");
    expect(checks("USt-IdNr.: DE1234567890", { seller: foreign }).seller.taxNumber).toBe("missing");
  });

  it("wants the right house number", () => {
    expect(checks("2000 Próbafalva, Kőris utca 22/B").seller.address).toBe("found");
    expect(checks("2000 Próbafalva, Kőris utca 221.").seller.address).toBe("missing");
  });

  it.each([
    ["Sorszám: fgy-2026/11", true],
    ["Sorszám: FGY–2026 / 11", true],
    ["Sorszám: FGY-2026/112", false],
    ["Sorszám: XFGY-2026/11", false],
    ["Sorszám: AB-FGY-2026/11", false],
    ["Sorszám: FGY-2026/12", false],
  ])("looks for the whole invoice number in %s", (text, isThere) => {
    expect(checks(text).invoiceNumber).toBe(isThere ? "found" : "missing");
  });

  it.each([
    ["700000", "700000 Ft", true],
    ["700000", "700.000,- Ft", true],
    ["700000", "700,000.00 HUF", true],
    ["700000", "1 700 000 Ft", false],
    ["700000", "1.700.000 Ft", false],
    ["700000", "700 000 000 Ft", false],
    ["700000", "700 000,50 Ft", false],
    ["700000", "7000000", false],
    ["8062.5", "€8,062.50", true],
    ["8062.50", "8 062,5 EUR", true],
    ["8062.50", "8 062,00 EUR", false],
    ["700", "700,000", false],
  ])("looks for %s in %s", (amount, text, isThere) => {
    expect(checks(text, { amount, currencyCode: "EUR" }).amount).toBe(
      isThere ? "found" : "missing",
    );
  });

  it("reads ß as ss", () => {
    const german = { ...seller, address: "10115 Musterstadt, Hauptstrasse 5" };

    expect(checks("Hauptstraße 5, 10115 Musterstadt", { seller: german }).seller.address).toBe(
      "found",
    );
  });

  it("does not trust an amount beside a number that a scan was not read surely at", () => {
    expect(checks(`Nettó ${UNSURE_NUMBER} 700 000 Ft`).amount).toBe("missing");
    expect(checks(`Nettó 700 000 ${UNSURE_NUMBER} Ft`).amount).toBe("missing");
    expect(checks(`${UNSURE_NUMBER} db, nettó 700 000 Ft`).amount).toBe("found");
  });

  it("accepts whole forints for an amount with fillér, and only forints", () => {
    const amount = "123456.67";

    expect(checks("123 457 Ft", { amount }).amount).toBe("found");
    expect(checks("123 457 EUR", { amount, currencyCode: "EUR" }).amount).toBe("missing");
  });
});

describe("invoiceNumberKey", () => {
  it("ignores case, spaces and the kind of dash, and nothing else", () => {
    expect(invoiceNumberKey(" fgy – 2026/11 ")).toBe(invoiceNumberKey("FGY-2026/11"));
    expect(invoiceNumberKey("2026/1-11")).not.toBe(invoiceNumberKey("2026/11-1"));
    expect(invoiceNumberKey("2026/01")).not.toBe(invoiceNumberKey("2026/1"));
  });
});
