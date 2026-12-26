// @vitest-environment node
import { describe, expect, it } from "vitest";

import { readPayslipParties } from "./payslip-parties";
import { extractPdfTextItems } from "./pdf-text";
import { buildSyntheticPayslipPdf } from "./synthetic-payslip-pdf";

const read = async (options: Parameters<typeof buildSyntheticPayslipPdf>[0]) =>
  readPayslipParties(await extractPdfTextItems(buildSyntheticPayslipPdf(options)));

describe("the header of a payslip", () => {
  it("names the two parties with their numbers and addresses", async () => {
    expect(
      await read({
        address: "2000 Próbafalva, Fa utca 2.",
        employerSeat: "1000 Mintaváros, Tér 1.",
      }),
    ).toEqual({
      year: 2026,
      month: 11,
      employee: {
        name: "Teszt Elek",
        taxIdentifier: "1234567890",
        address: "2000 Próbafalva, Fa utca 2.",
      },
      employer: {
        name: "Teszt Kft.",
        taxNumber: "12345678-2-18",
        seat: "1000 Mintaváros, Tér 1.",
      },
    });
  });

  it("does not take the employer's address, or any other line, for the employee's", async () => {
    const parties = await read({ employerSeat: "1000 Mintaváros, Tér 1." });
    expect(parties?.employee.address).toBeNull();
    expect((await read({ address: "Osztály: Fejlesztés" }))?.employee.address).toBeNull();
  });

  it("reads nothing without a month", async () => {
    expect(await read({ header: "Összesített lap" })).toBeNull();
  });
});
