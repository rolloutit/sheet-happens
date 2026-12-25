import { describe, expect, it } from "vitest";

import { matchInvoiceAmount } from "./invoice-amount";

const huf = (amount: string) => ({ amount, currencyCode: "HUF" });
const eur = (amount: string) => ({ amount, currencyCode: "EUR" });

describe("matchInvoiceAmount", () => {
  it("matches the net amount", () => {
    expect(matchInvoiceAmount(huf("1500000"), huf("1500000.00"))).toBe("net");
  });

  it("recognizes the same invoice when its gross amount was typed in", () => {
    expect(matchInvoiceAmount(huf("1500000"), huf("1905000"))).toBe("gross");
    // 640 035 + 27% is 812 844.45, which the invoice rounds to whole forints.
    expect(matchInvoiceAmount(huf("640035"), huf("812844"))).toBe("gross");
    // 1 000.50 is invoiced as 1 001, and 1 001 + 27% is 1 271.27.
    expect(matchInvoiceAmount(huf("1000.50"), huf("1271"))).toBe("gross");
    expect(matchInvoiceAmount(huf("1000.50"), huf("1272"))).toBe("gross");
    expect(matchInvoiceAmount(eur("1234.55"), eur("1567.88"))).toBe("gross");
  });

  it("does not excuse any other difference", () => {
    expect(matchInvoiceAmount(huf("640035"), huf("812846"))).toBe("different");
    expect(matchInvoiceAmount(huf("640035"), huf("640036"))).toBe("different");
    expect(matchInvoiceAmount(huf("640035"), huf("672037"))).toBe("different");
    expect(matchInvoiceAmount(eur("1234.55"), eur("1567.90"))).toBe("different");
    expect(matchInvoiceAmount(huf("0"), huf("0.5"))).toBe("different");
  });

  it("never matches across currencies", () => {
    expect(matchInvoiceAmount(huf("1000"), eur("1000"))).toBe("currency");
  });
});
