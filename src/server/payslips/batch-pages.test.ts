// @vitest-environment node
import { inflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import {
  namesOverlap,
  readPrintedPayslip,
  sortPayslipPages,
  splitHungarianName,
  type BatchMember,
  type PrintedPayslip,
} from "./batch-pages";
import { extractPdfTextItems, openPdfPages } from "./pdf-text";
import { buildSyntheticPayslipBatchPdf } from "./synthetic-payslip-pdf";

const page = (number: number, rest: Partial<PrintedPayslip> = {}): PrintedPayslip => ({
  page: number,
  hasText: true,
  name: "Teszt Elek",
  taxIdentifier: "1111111111",
  month: "2026-11",
  employerTaxNumber: "12345678",
  hasWage: true,
  ...rest,
});
const member = (
  lastName: string,
  firstName: string,
  rest: Partial<BatchMember> = {},
): BatchMember => ({
  id: `${lastName} ${firstName}`,
  displayName: `${firstName} ${lastName}`,
  firstName,
  lastName,
  kind: "employee",
  taxIdentifier: null,
  ...rest,
});
const sort = (
  pages: PrintedPayslip[],
  members: BatchMember[],
  rest: Partial<Parameters<typeof sortPayslipPages>[1]> = {},
) =>
  sortPayslipPages(pages, {
    members,
    uploaded: [],
    currentMonth: "2026-12",
    companyTaxNumber: "12345678",
    ...rest,
  });

/** The file as it is, and once more what its compressed streams hold. */
function inflateStreams(pdf: Uint8Array) {
  const raw = Buffer.from(pdf).toString("latin1");
  const streams = [...raw.matchAll(/FlateDecode[^\n]*stream\r?\n([\s\S]*?)\r?\nendstream/g)];
  return [raw, ...streams.map(([, data]) => inflateSync(Buffer.from(data!, "latin1")))].join("\n");
}

describe("reading the accountant's PDF", () => {
  const pdf = buildSyntheticPayslipBatchPdf([
    { name: "Teszt Elek", taxIdentifier: "1111111111", wage: true },
    { name: "Próba Anna Mária", taxIdentifier: "2222222222", header: "2026. október" },
    [],
    [{ text: "Összesítés", x: 20, y: 700 }],
  ]);

  it("reads name, tax identifier, month and employer page by page", async () => {
    const pages = await openPdfPages(pdf);
    const read = [];
    for (let number = 1; number <= pages.pageCount; number += 1) {
      read.push(readPrintedPayslip(number, await pages.readPage(number)));
    }
    await pages.close();
    expect(read).toEqual([
      page(1),
      page(2, {
        name: "Próba Anna Mária",
        taxIdentifier: "2222222222",
        month: "2026-10",
        hasWage: false,
      }),
      expect.objectContaining({ page: 3, hasText: false, name: null, month: null }),
      expect.objectContaining({ page: 4, hasText: true, name: null, month: null }),
    ]);
  });

  it("cuts out one person's page with nothing of anybody else in the file", async () => {
    const pages = await openPdfPages(pdf);
    const cut = await pages.cut([2]);
    await pages.close();
    const own = readPrintedPayslip(1, await extractPdfTextItems(cut));
    expect(own).toMatchObject({ name: "Próba Anna Mária", taxIdentifier: "2222222222" });
    const reopened = await openPdfPages(cut);
    expect(reopened.pageCount).toBe(1);
    await reopened.close();
    const everything = inflateStreams(cut);
    expect(everything).toContain("2222222222");
    expect(everything).not.toContain("1111111111");
  });
});

describe("whose page is whose", () => {
  it("takes the tax identifier over the name", () => {
    const [row] = sort(
      [page(1, { name: "Minta Anna" })],
      [
        member("Teszt", "Anna", { taxIdentifier: "1111111111" }),
        member("Minta", "Anna", { taxIdentifier: "9999999999" }),
      ],
    );
    expect(row).toMatchObject({
      memberId: "Teszt Anna",
      reasons: ["name_changed"],
      selected: true,
    });
  });

  it("takes a full name for certain, and a partial one only as a suggestion", () => {
    const rows = sort(
      [page(1), page(2, { name: "Próba Anna Mária", taxIdentifier: "2222222222" })],
      [member("Teszt", "Elek"), member("Próba", "Anna")],
    );
    expect(rows).toMatchObject([
      { memberId: "Teszt Elek", reasons: [], selected: true },
      { memberId: "Próba Anna", reasons: ["partial_name"], selected: false },
    ]);
  });

  it("does not suggest somebody who is known to have another tax identifier", () => {
    const members = [member("Próba", "Anna", { taxIdentifier: "3333333333" })];
    const [partial] = sort([page(1, { name: "Próba Anna Mária" })], members);
    expect(partial).toMatchObject({ memberId: null, reasons: ["no_match"] });
    const [same] = sort([page(1, { name: "Próba Anna" })], members);
    expect(same).toMatchObject({
      memberId: "Próba Anna",
      reasons: ["tax_id_differs"],
      selected: false,
    });
  });

  it("gives a person to the page that fits fully, not to the one that fits in part", () => {
    const rows = sort(
      [page(1), page(2, { name: "Teszt Elek Imre", taxIdentifier: "2222222222" })],
      [member("Teszt", "Elek")],
    );
    expect(rows).toMatchObject([
      { memberId: "Teszt Elek", reasons: [], selected: true },
      { memberId: null, reasons: ["no_match"], selected: false },
    ]);
  });

  it("leaves two members of one name to the admin", () => {
    const [row] = sort(
      [page(1)],
      [member("Teszt", "Elek", { id: "1" }), member("Teszt", "Elek", { id: "2" })],
    );
    expect(row).toMatchObject({ memberId: null, reasons: ["several_people"], newEmployee: null });
  });

  it("says why somebody the app knows cannot have a payslip", () => {
    for (const kind of ["contractor", "archived"] as const) {
      const [row] = sort([page(1)], [member("Teszt", "Elek", { kind })]);
      expect(row).toMatchObject({ memberId: null, reasons: [kind], newEmployee: null });
    }
  });

  it("offers to add somebody new from the month of the payslip, without the title", () => {
    const [row] = sort([page(1, { name: "Dr. Próba Anna Mária", hasWage: false })], []);
    expect(row).toMatchObject({
      reasons: ["no_match", "no_wage"],
      newEmployee: { lastName: "Próba", firstName: "Anna Mária", startDate: "2026-11-01" },
    });
  });

  it("does not tick what may be wrong about the month or the employer", () => {
    const people = ["A", "B", "C", "D", "E", "F"].map((name) => member("Teszt", name.repeat(3)));
    const of = (index: number, rest: Partial<PrintedPayslip> = {}) =>
      page(index + 1, {
        name: `Teszt ${people[index]!.firstName}`,
        taxIdentifier: `${index}`.repeat(10),
        ...rest,
      });
    const rows = sort(
      [
        of(0),
        of(1),
        of(2, { month: null }),
        of(3, { month: "2027-01" }),
        of(4, { month: "2026-10" }),
        of(5, { employerTaxNumber: "87654321" }),
      ],
      people,
      { uploaded: [{ memberId: people[1]!.id, month: "2026-11" }] },
    );
    expect(rows.map(({ reasons, selected }) => [reasons, selected])).toEqual([
      [[], true],
      [["already_uploaded"], false],
      [["month_missing"], false],
      [["future_month"], false],
      [["other_month"], true],
      [["other_employer"], false],
    ]);
  });

  it("keeps the pages of one payslip together", () => {
    const rows = sort([page(1), page(2)], [member("Teszt", "Elek")]);
    expect(rows).toMatchObject([{ pages: [1, 2], reasons: ["several_pages"], selected: true }]);
  });

  it("marks pages it cannot read", () => {
    const blank = { name: null, taxIdentifier: null, month: null };
    const rows = sort([page(1, { ...blank, hasText: false }), page(2, blank)], []);
    expect(rows.map(({ reasons }) => reasons)).toEqual([
      ["unreadable", "month_missing"],
      ["name_missing", "month_missing"],
    ]);
  });
});

describe("names", () => {
  it("compares them as words, in any order and without titles", () => {
    const anna = { displayName: "Anna Próba", firstName: "Anna", lastName: "Próba" };
    expect(namesOverlap("Dr. Próba Anna Mária", anna)).toBe(true);
    expect(namesOverlap("Próba Mária", anna)).toBe(false);
    expect(namesOverlap("Próba", anna)).toBe(false);
  });

  it("splits a Hungarian name with the family name first", () => {
    expect(splitHungarianName("Teszt Elek")).toEqual({ lastName: "Teszt", firstName: "Elek" });
  });
});
