import { describe, expect, it } from "vitest";

import { hungarianAmountInWords, hungarianNumber } from "./amount-in-words";

describe("a number in Hungarian words", () => {
  it.each([
    [0, "nulla"],
    [2, "kettő"],
    [10, "tíz"],
    [12, "tizenkettő"],
    [20, "húsz"],
    [22, "huszonkettő"],
    [30, "harminc"],
    [100, "száz"],
    [101, "százegy"],
    [212, "kétszáztizenkettő"],
    [999, "kilencszázkilencvenkilenc"],
    [1000, "ezer"],
    [1001, "ezeregy"],
    [1999, "ezerkilencszázkilencvenkilenc"],
    [2000, "kétezer"],
    [2001, "kétezer-egy"],
    [12_000, "tizenkétezer"],
    [20_000, "húszezer"],
    [101_000, "százegyezer"],
    [102_002, "százkétezer-kettő"],
    [345_000, "háromszáznegyvenötezer"],
    [612_500, "hatszáztizenkétezer-ötszáz"],
    [1_000_000, "egymillió"],
    [1_001_000, "egymillió-ezer"],
    [1_250_000, "egymillió-kétszázötvenezer"],
    [2_002_000, "kétmillió-kétezer"],
    [2_000_002, "kétmillió-kettő"],
    [1_234_567, "egymillió-kétszázharmincnégyezer-ötszázhatvanhét"],
    [3_000_000_000, "hárommilliárd"],
  ])("%i", (value, words) => {
    expect(hungarianNumber(value)).toBe(words);
  });
});

describe("an amount in Hungarian words", () => {
  it("names the currency", () => {
    expect(hungarianAmountInWords("345000", "HUF")).toBe("háromszáznegyvenötezer forint");
    expect(hungarianAmountInWords("2500.00", "EUR")).toBe("kétezer-ötszáz euró");
  });

  it("says the part after the decimal point", () => {
    expect(hungarianAmountInWords("2500.5", "EUR")).toBe("kétezer-ötszáz egész ötven század euró");
    expect(hungarianAmountInWords("0.05", "EUR")).toBe("nulla egész öt század euró");
  });
});
