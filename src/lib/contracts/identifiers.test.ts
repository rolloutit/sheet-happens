import { describe, expect, it } from "vitest";

import { isValidIdentifier, maskIdentifier, normalizeIdentifier } from "./identifiers";

/** Made-up numbers with a correct check digit. */
const TAJ = "123456788";
const TAX = "8123456786";

describe("the identifiers of a person", () => {
  it("takes them with or without separators", () => {
    expect(isValidIdentifier("socialSecurityNumber", TAJ)).toBe(true);
    expect(isValidIdentifier("socialSecurityNumber", "123 456 788")).toBe(true);
    expect(isValidIdentifier("socialSecurityNumber", "123-456-788")).toBe(true);
    expect(isValidIdentifier("taxIdentifier", TAX)).toBe(true);
    expect(normalizeIdentifier("123 456-788")).toBe(TAJ);
  });

  it.each([
    ["socialSecurityNumber", "123456789"],
    ["socialSecurityNumber", "213456788"],
    ["socialSecurityNumber", "12345678"],
    ["socialSecurityNumber", "12345678a"],
    ["socialSecurityNumber", ""],
    ["taxIdentifier", "8123456785"],
    ["taxIdentifier", "7123456786"],
    ["taxIdentifier", TAJ],
  ] as const)("refuses %s %s", (kind, value) => {
    expect(isValidIdentifier(kind, value)).toBe(false);
  });

  it("shows the last three digits only", () => {
    expect(maskIdentifier(TAJ)).toBe("••••••788");
  });
});
