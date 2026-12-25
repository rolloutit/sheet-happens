import { describe, expect, it } from "vitest";

import { isAmountInput, normalizeAmountInput } from "./rate-amount";

describe("rate amounts", () => {
  it("takes a Hungarian decimal comma and thousands spaces", () => {
    expect(normalizeAmountInput(" 1 234,5 ")).toBe("1234.5");
    expect(normalizeAmountInput("12\u00a0000")).toBe("12000");
  });

  it.each(["1", "45.5", "7777.77"])("accepts %s", (value) => {
    expect(isAmountInput(value)).toBe(true);
  });

  it.each(["", "0", "0.00", "-5", "1.234", "1.2.3", "1e3", "abc"])("refuses %j", (value) => {
    expect(isAmountInput(value)).toBe(false);
  });
});
