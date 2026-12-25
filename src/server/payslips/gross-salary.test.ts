// @vitest-environment node
import { describe, expect, it } from "vitest";

import { readPayslipGross } from "./gross-salary";
import { buildSyntheticPayslipPdf } from "./synthetic-payslip-pdf";

const owner = { displayName: "Elek Teszt", firstName: "Elek", lastName: "Teszt" };
const read = (options: Parameters<typeof buildSyntheticPayslipPdf>[0], month = "2026-11") =>
  readPayslipGross(buildSyntheticPayslipPdf(options), { owner, month });

describe("the gross salary on a payslip", () => {
  it.each([
    ["654 321", 65_432_100],
    ["1.234.567 Ft", 123_456_700],
    ["654321,00", 65_432_100],
  ])("reads %s", async (gross, cents) => {
    expect(await read({ gross })).toBe(cents);
  });

  it.each(["65 43", "12,5", "0", "-654 321", "654 321 EUR"])(
    "does not guess at %s",
    async (gross) => {
      expect(await read({ gross })).toBeNull();
    },
  );

  it("does not take the next column for it", async () => {
    expect(await read({})).toBeNull();
  });

  it("reads nothing from the payslip of another person or month, or from another file", async () => {
    expect(await read({ gross: "654 321", name: "Minta Mária" })).toBeNull();
    expect(await read({ gross: "654 321" }, "2026-10")).toBeNull();
    expect(await read({ gross: "654 321", header: "2025. november" })).toBeNull();
    expect(
      await readPayslipGross(new TextEncoder().encode("%PDF-broken"), { owner, month: "2026-11" }),
    ).toBeNull();
  });
});
