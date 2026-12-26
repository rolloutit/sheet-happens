import { describe, expect, it } from "vitest";

import { isBankAccountNumber, isUsableInvoiceNumber, readInvoiceNumbers } from "./invoice-number";

describe("isBankAccountNumber", () => {
  it.each([
    "11111111-11111111-11111111",
    "111111111111111111111111",
    "11111111 11111111 11111111",
    "11111111-11111111",
    "HU21111111111111111111111111",
    "HU21 1111 1111 1111 1111 1111 1111",
    "gb82 west 1234 5698 7654 32",
  ])("knows %j", (value) => {
    expect(isBankAccountNumber(value)).toBe(true);
  });

  it.each([
    "E-AB-2026-5",
    "2031/00007",
    "2031_00007",
    "XY2031 NR. 0042",
    "123456789012",
    // An invoice can have as many digits, but not with the right check digits.
    "111111111111111111111112",
    "HU22111111111111111111111111",
    // The check digits of an IBAN by chance, but no country, or another length than there.
    "AB260000000000052",
    "HU260000000000026",
    // In one group it may well be the number of an invoice.
    "1111111111111111",
    "00000000-00000000",
    "",
  ])("lets %j be an invoice number", (value) => {
    expect(isBankAccountNumber(value)).toBe(false);
  });
});

describe("isUsableInvoiceNumber", () => {
  it.each([
    ["E-AB-2026-5", true],
    ["2031/00007", true],
    ["no-invoice", false],
    ["", false],
    ["11111111-11111111-11111111", false],
  ])("%j: %s", (value, expected) => {
    expect(isUsableInvoiceNumber(value)).toBe(expected);
  });
});

describe("readInvoiceNumbers", () => {
  it.each([
    ["Számla sorszáma: E-AB-2026-5\nKelte: 2026.09.11.", ["E-AB-2026-5"]],
    ["SZÁMLASZÁM\n2031/00007.", ["2031/00007"]],
    ["Invoice No. INV–0042 Date 01/02/2031", ["INV-0042"]],
    // The bank account is under the same word.
    ["Sorszám: AB-1 Számlaszám: 11111111-11111111-11111111", ["AB-1"]],
    ["Bankszámlaszám: 1111 1111 1111 1111", []],
    ["Számlaszám: HU28 1111 1111 1111", []],
    ["Bankszámlaszám: AB-1111", []],
    ["Számla száma: AB2031 NR. 0042", []],
    ["Számla sorszáma Kelte 2031.01.02", []],
    ["Számla sorszáma: 2031.01.02", []],
    ["No label, E-AB-2026-5", []],
  ])("reads %j", (text, expected) => {
    expect(readInvoiceNumbers(text)).toEqual(expected);
  });
});
