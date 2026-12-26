// @vitest-environment node
import { describe, expect, it } from "vitest";

import { readPayslipBaseSalary } from "./base-salary";
import { buildSyntheticPayslipPdf } from "./synthetic-payslip-pdf";

const owner = { displayName: "Elek Teszt", firstName: "Elek", lastName: "Teszt" };
const read = (options: Parameters<typeof buildSyntheticPayslipPdf>[0], month = "2026-11") =>
  readPayslipBaseSalary(buildSyntheticPayslipPdf(options), { owner, month });

describe("the base salary on a payslip", () => {
  it("is the contracted one, whatever was paid in the month", async () => {
    // A bonus doubles the gross, and a sick week lowers the regular pay.
    expect(await read({ base: "654 321", regular: "498 765", gross: "1 308 642" })).toEqual({
      ...{ cents: 65_432_100, isUnpaid: false },
    });
    expect(await read({ base: "1 234 567" })).toEqual({ cents: 123_456_700, isUnpaid: false });
  });

  it("says when nothing was paid of it", async () => {
    expect(await read({ base: "654 321", regular: "0" })).toEqual({
      ...{ cents: 65_432_100, isUnpaid: true },
    });
  });

  it("does not take another amount for it", async () => {
    expect(await read({ gross: "654 321" })).toBeNull();
    for (const base of ["0", "65 43", "2 500 Ft/óra"]) expect(await read({ base })).toBeNull();
  });

  it("reads nothing from the payslip of another person or month, or from another file", async () => {
    const base = "654 321";
    expect(await read({ base, name: "Minta Mária" })).toBeNull();
    expect(await read({ base }, "2026-10")).toBeNull();
    const broken = new TextEncoder().encode("%PDF-broken");
    expect(await readPayslipBaseSalary(broken, { owner, month: "2026-11" })).toBeNull();
  });
});
