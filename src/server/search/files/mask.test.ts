import { describe, expect, it } from "vitest";

import { toFileWords } from "./file-words";
import { maskIdentifiers } from "./mask";

/*
 * Made-up numbers with a correct check digit: TAJ 123456788 and tax id 8123456786.
 */
describe("maskIdentifiers", () => {
  it.each([
    ["a TAJ number", "TAJ: 123456788", "123456788"],
    ["a TAJ number in threes", "TAJ 123 456 788 Budapest", "456"],
    ["a TAJ number with dashes", "TAJ 123-456-788", "456"],
    ["a TAJ number over three lines", "123\n456\n788", "456"],
    ["a TAJ number with spaced dashes", "TAJ: 123 - 456 - 788", "456"],
    ["a TAJ number with wide gaps", "123   456   788", "456"],
    ["a TAJ number in boxes", "1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 8", "5"],
    ["a TAJ number with underscores", "123_456_788", "456"],
    ["a TAJ number digit by digit", "1 2 3 4 5 6 7 8 8", "5"],
    ["a TAJ number beside an amount", "42 123 456 788 900", "456"],
    ["a tax id", "Teszt Elek (8123456786)", "8123456786"],
    ["a tax id in groups", "8 123 456 786", "456"],
    ["a mistyped identifier", "8123456789", "8123456789"],
    ["an account number", "11773016-11111018-00000000", "11111018"],
    ["an account number in fours", "1177 3016 1111 1018 2222 3333", "3016"],
    ["the end of an account number in fours", "1177 3016 1111 1018 2222 3333", "3333"],
    ["an IBAN", "HU42 1177 3016 1111 1018 0000 0000", "1018"],
  ])("takes out %s", (_name, text, hidden) => {
    expect(maskIdentifiers(text)).not.toContain(hidden);
  });

  it.each([
    "Bruttó 1 250 000 Ft",
    "450 000 120 000",
    "1 250 000,50 Ft",
    "2026.11.01",
    "2026. november",
    "168 óra",
  ])("leaves %s findable", (text) => {
    const digits = (value: string) => value.match(/\d+/g);
    expect(digits(maskIdentifiers(text))).toEqual(digits(text));
  });

  it("keeps the text around a number", () => {
    expect(maskIdentifiers("Név: Teszt Elek (8123456786) Bér")).toMatch(
      /^Név: Teszt Elek \(\s*\) Bér$/,
    );
  });
});

describe("toFileWords", () => {
  it("stores each folded word once, in alphabetical order, between spaces", () => {
    expect(toFileWords("Szabadság: Összes, összes\nárvíztűrő!", "PAYSLIP")).toBe(
      " arvizturo osszes szabadsag ",
    );
  });

  it("reads the ligatures and soft hyphens PDFs contain", () => {
    expect(toFileWords("o\uFB03ce szabad\u00ADság", "HOURS_PROOF")).toBe(" office szabadsag ");
  });

  it("hides identifiers in payslips and sick notes, not a company's number on an invoice", () => {
    const text = "Adószám 12345678-1-42";
    expect(toFileWords(text, "PAYSLIP")).not.toContain("12345678");
    expect(toFileWords(text, "SICK_NOTE")).not.toContain("12345678");
    expect(toFileWords(text, "CONTRACTOR_INVOICE")).toContain(" 12345678 ");
  });

  it("keeps no number read from a picture of them, and no number of a sick note at all", () => {
    // One digit misread, and the check digit no longer gives the TAJ number away.
    const misread = "TAJ 128 456 7gg";
    expect(toFileWords("Bruttó 987 654", "PAYSLIP", misread)).toBe(" 654 987 brutto taj ");
    expect(toFileWords(misread, "SICK_NOTE", misread)).toBe(" taj ");
    expect(toFileWords("", "CONTRACTOR_INVOICE", misread)).toBe(" 128 456 7gg taj ");
  });

  it("is empty when there is nothing to find", () => {
    expect(toFileWords(" \n - . ", "PAYSLIP")).toBe("");
    expect(toFileWords("x".repeat(61), "PAYSLIP")).toBe("");
  });
});
