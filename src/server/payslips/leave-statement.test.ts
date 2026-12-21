import { describe, expect, it } from "vitest";

import {
  parseDaysToHalfDays,
  parsePayslipLeave,
  payslipNameMatchesMember,
} from "./leave-statement";
import { extractPdfTextItems, type PdfTextItem } from "./pdf-text";
import { buildSyntheticPayslipPdf } from "./synthetic-payslip-pdf";

function item(str: string, x: number, y: number, width = str.length * 5): PdfTextItem {
  return { str, x, y, width };
}

/** The leave block plus the decoys a real payslip has, in a deliberately scrambled order. */
function payslipItems(
  overrides: { total?: string; used?: string; available?: string } = {},
): PdfTextItem[] {
  const { total = "33", used = "11", available = "22" } = overrides;
  return [
    item(total, 126.5, 329.1, 10),
    item("Teszt Elek (1234567890)", 15.7, 786.1, 116),
    item("Összes járandóság:", 18, 168.4, 75.8),
    item("0", 354.2, 262.4, 5),
    item("Fizetett szabadság:", 21, 713.2, 69.6),
    item("1", 131.5, 712.4, 5),
    item("2026. november", 239.2, 804.7, 83.4),
    item("Összes levonás:", 149.3, 168.4, 62.9),
    item("Teszt Kft. (12345678-2-18)", 434.4, 786.1, 116),
    item("Fizetett szabadság", 34.6, 344.4, 88.8),
    item("Összes:", 21, 330, 29.1),
    item(used, 126.5, 317.8, 10),
    item("Eddig felhasznált:", 21, 318.7, 63.5),
    item(available, 126.5, 293.8, 10),
    item("Felhasználható:", 21, 295.4, 56.6),
    item("Összesen (pénzbeli):", 21, 450, 90),
    item("20", 126.5, 449, 10),
  ];
}

describe("parsePayslipLeave", () => {
  it("reads total, used, available, period and name from a scrambled page", () => {
    expect(parsePayslipLeave(payslipItems())).toEqual({
      ok: true,
      figures: {
        year: 2026,
        month: 11,
        name: "Teszt Elek",
        totalHalfDays: 66,
        usedHalfDays: 22,
        availableHalfDays: 44,
      },
    });
  });

  it("accepts a decimal comma and converts to half days", () => {
    const result = parsePayslipLeave(
      payslipItems({ total: "25,5", used: "11", available: "14,5" }),
    );
    expect(result).toMatchObject({
      ok: true,
      figures: { totalHalfDays: 51, usedHalfDays: 22, availableHalfDays: 29 },
    });
  });

  it("joins a label that the PDF split into pieces and ignores trailing spaces", () => {
    const items = payslipItems().filter((entry) => entry.str !== "Eddig felhasznált:");
    items.push(
      item("Eddig ", 21, 318.7, 24),
      item("felhasznált", 45, 318.7, 33),
      item(": ", 78, 318.7, 3),
    );
    expect(parsePayslipLeave(items)).toMatchObject({ ok: true, figures: { usedHalfDays: 22 } });
  });

  it("does not take the value of a decoy label in another column", () => {
    // "Fizetett szabadság:" in the other column carries 20 and 1 and must never be read.
    const items = [...payslipItems(), item("Összes:", 290, 330, 29), item("99", 330, 329.5, 10)];
    expect(parsePayslipLeave(items)).toMatchObject({ ok: true, figures: { totalHalfDays: 66 } });
  });

  it("fails when the leave block is missing", () => {
    const items = payslipItems().filter(
      (entry) => !["Eddig felhasznált:", "Felhasználható:"].includes(entry.str),
    );
    expect(parsePayslipLeave(items)).toEqual({ ok: false, reason: "leave_block_missing" });
  });

  it("fails when the totals label is missing, even though other Összes labels exist", () => {
    const items = payslipItems().filter((entry) => entry.str !== "Összes:");
    expect(parsePayslipLeave(items)).toEqual({ ok: false, reason: "leave_block_missing" });
  });

  it("fails when a label has no number beside it", () => {
    const items = payslipItems().filter((entry) => entry.y !== 293.8);
    expect(parsePayslipLeave(items)).toEqual({ ok: false, reason: "leave_block_missing" });
  });

  it("fails when a label appears twice", () => {
    const items = [...payslipItems(), item("Felhasználható:", 21, 100, 56.6)];
    expect(parsePayslipLeave(items)).toEqual({ ok: false, reason: "leave_block_missing" });
  });

  it("fails when total minus used is not available", () => {
    expect(parsePayslipLeave(payslipItems({ available: "21" }))).toEqual({
      ok: false,
      reason: "inconsistent_numbers",
    });
  });

  it("fails on a number that is not a multiple of half a day", () => {
    expect(
      parsePayslipLeave(payslipItems({ total: "33,3", used: "11", available: "22,3" })),
    ).toEqual({ ok: false, reason: "invalid_number" });
  });

  it("fails without a period or without exactly one employee name", () => {
    expect(
      parsePayslipLeave(payslipItems().filter((entry) => entry.str !== "2026. november")),
    ).toEqual({ ok: false, reason: "period_missing" });
    expect(
      parsePayslipLeave(payslipItems().filter((entry) => !entry.str.includes("1234567890"))),
    ).toEqual({ ok: false, reason: "name_missing" });
  });

  it("fails on an empty page", () => {
    expect(parsePayslipLeave([])).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("parseDaysToHalfDays", () => {
  it.each([
    ["33", 66],
    ["12,5", 25],
    ["0.5", 1],
    ["0", 0],
  ])("%s is %i half days", (text, expected) => {
    expect(parseDaysToHalfDays(text)).toBe(expected);
  });

  it.each(["", "-1", "1,25", "abc", "1 000"])("rejects %j", (text) => {
    expect(parseDaysToHalfDays(text)).toBeNull();
  });
});

describe("payslipNameMatchesMember", () => {
  const member = { displayName: "Teszt Elek", firstName: "Elek", lastName: "Teszt" };

  it.each(["Teszt Elek", "  TESZT   elek ", "Elek Teszt", "Tészt Élek"])("matches %j", (name) => {
    expect(payslipNameMatchesMember(name, member)).toBe(true);
  });

  it.each(["Teszt Elemér", "Teszt", ""])("rejects %j", (name) => {
    expect(payslipNameMatchesMember(name, member)).toBe(false);
  });
});

describe("extractPdfTextItems on real PDF bytes", () => {
  it("parses a synthetic payslip end to end", async () => {
    const items = await extractPdfTextItems(buildSyntheticPayslipPdf({}));
    expect(items.length).toBeGreaterThan(10);
    expect(parsePayslipLeave(items)).toEqual({
      ok: true,
      figures: {
        year: 2026,
        month: 11,
        name: "Teszt Elek",
        totalHalfDays: 66,
        usedHalfDays: 22,
        availableHalfDays: 44,
      },
    });
  });

  it("reads a decimal comma from the bytes", async () => {
    const items = await extractPdfTextItems(
      buildSyntheticPayslipPdf({ total: "12,5", used: "2", available: "10,5" }),
    );
    expect(parsePayslipLeave(items)).toMatchObject({
      ok: true,
      figures: { totalHalfDays: 25, usedHalfDays: 4, availableHalfDays: 21 },
    });
  });

  it("reports a missing leave block from the bytes", async () => {
    const items = await extractPdfTextItems(buildSyntheticPayslipPdf({ omitLeaveBlock: true }));
    expect(parsePayslipLeave(items)).toEqual({ ok: false, reason: "leave_block_missing" });
  });

  it("leaves the caller's buffer usable", async () => {
    const bytes = buildSyntheticPayslipPdf({});
    await extractPdfTextItems(bytes);
    expect(bytes.byteLength).toBeGreaterThan(0);
  });
});
