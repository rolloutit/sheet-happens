import { describe, expect, it } from "vitest";

import {
  contractField,
  contractFieldKeys,
  fillGaps,
  hasValue,
  inlinesToText,
  listGaps,
  mapInlines,
  projectTermsOf,
  text,
  type ContractContent,
  type ContractDetails,
  type ContractLanguage,
} from "@/src/lib/contracts";

import { parseEditedContent } from "./content-schema";
import { alignFeeRow, buildOrderContent, carryOverText, tableRows } from "./order-content";
import { orderDetails, orderValues } from "./test-support";

const build = (
  language: ContractLanguage,
  details: ContractDetails = orderDetails,
  replacesEarlierPay = true,
) => buildOrderContent({ language, details, reference: "REF-1", replacesEarlierPay });

function rowText(content: ContractContent, key: string, language: ContractLanguage) {
  const row = tableRows(content)!.find((candidate) => candidate.key === key)!;
  return row.lines.map((line) => inlinesToText(line.content, orderValues, language)).join("\n");
}
const plain = (value: string) => value.replaceAll(/[\u00a0\u202f]/g, " ");

describe("the fee of an order", () => {
  it("says the amount, the VAT, the first day and the pay it replaces, in Hungarian", () => {
    expect(plain(rowText(build("hu"), "fee", "hu"))).toBe(
      "17 250,50 HUF/óra + áfa, 2027. február 1. napjától. Ez a díj a korábbi 35 EUR/óra helyébe lép.",
    );
  });

  it("says the same in English, with English numbers and dates", () => {
    expect(plain(rowText(build("en"), "fee", "en"))).toBe(
      "17,250.50 HUF/hour + VAT, from 1 February 2027. It replaces the earlier fee of 35 EUR/hour.",
    );
  });

  it("mentions no earlier pay on a first order, and no VAT where none is added", () => {
    const first = build("hu", { ...orderDetails, "contractor.vatAdded": "no" }, false);
    expect(plain(rowText(first, "fee", "hu"))).toBe(
      "17 250,50 HUF/óra, 2027. február 1. napjától.",
    );
  });

  it("is written again only when an earlier pay appears or goes", () => {
    const input = { language: "hu", details: orderDetails, reference: "REF-1" } as const;
    const first = build("hu", orderDetails, false);
    expect(alignFeeRow(first, { ...input, replacesEarlierPay: false })).toBe(first);
    const later = alignFeeRow(first, { ...input, replacesEarlierPay: true });
    expect(hasValue(later, "previousFee")).toBe(true);
    expect(tableRows(later)).toHaveLength(tableRows(first)!.length);
  });
});

describe("missing details", () => {
  const bare = Object.fromEntries(
    Object.keys(orderDetails).map((key) => [key, null]),
  ) as ContractDetails;

  it("leaves a gap for every required one and only for those", () => {
    const gaps = new Set([...listGaps(build("hu", bare)), ...listGaps(build("en", bare))]);
    const required = contractFieldKeys("order").filter(
      (key) =>
        contractField(key).required &&
        ![
          "contractor.registrationNumber",
          "project.clientName",
          // Decides which tab opens first; it is not printed.
          "contractor.preferredLanguage",
        ].includes(key),
    );
    expect([...gaps].sort()).toEqual([...required].sort());
  });

  it("fills the gaps once the details are known, a list as separate items", () => {
    const filled = fillGaps(build("hu", bare), orderDetails, "hu");
    expect(listGaps(filled)).toEqual([]);
    expect(rowText(filled, "services", "hu")).toBe("Tervezés\nFejlesztés és tesztelés");
    expect(plain(rowText(filled, "fee", "hu"))).toContain("/óra + áfa, 2027.");
    expect(rowText(filled, "framework", "hu")).toContain("kelte: 2025. március 4. Ez a");
  });

  it("keeps the gaps nobody has filled", () => {
    const filled = fillGaps(build("hu", bare), { ...bare, "company.seat": "Itt" }, "hu");
    expect(listGaps(filled)).not.toContain("company.seat");
    expect(listGaps(filled)).toContain("company.taxNumber");
  });
});

describe("the next order of the same person and project", () => {
  it("keeps what was written about the project and makes the rest anew", () => {
    const earlier = build("hu", { ...orderDetails, "contractor.seat": "Régi cím" }, false);
    const edited: ContractContent = {
      ...earlier,
      blocks: earlier.blocks.map((block) =>
        block.type === "fieldTable"
          ? {
              ...block,
              rows: [
                { id: "own", label: [text("Eszközök")], lines: [] },
                ...block.rows
                  .filter((row) => row.key !== "penalty" && row.key !== "framework")
                  .map((row) =>
                    row.key === "task"
                      ? { ...row, lines: [{ id: "t", content: [text("Átírt feladat")] }] }
                      : row,
                  ),
              ],
            }
          : block,
      ),
    };

    const next = carryOverText(build("hu"), edited);
    const keys = tableRows(next)!.map((row) => row.key ?? row.id);
    expect(keys[0]).toBe("own");
    expect(keys).not.toContain("penalty");
    // Taken out of the last one, but every order has to name its framework contract.
    expect(keys).toContain("framework");
    expect(rowText(next, "task", "hu")).toBe("Átírt feladat");
    expect(rowText(next, "fee", "hu")).toContain("helyébe lép");
    expect(JSON.stringify(next)).not.toContain("Régi cím");
  });

  it("gives back the project's terms as the form would hold them", () => {
    expect(projectTermsOf(build("hu"), "hu")).toEqual(
      Object.fromEntries(
        Object.entries(orderDetails).filter(
          ([key]) =>
            key.startsWith("project.") && (key.endsWith("Hu") || key === "project.clientName"),
        ),
      ),
    );
  });
});

describe("an edited order", () => {
  const without = (content: ContractContent, key: string) =>
    mapInlines(content, (inlines) =>
      inlines.filter((item) => item.type !== "value" || item.key !== key),
    );

  it("is refused without one of its linked values", () => {
    for (const key of ["fee", "effectiveFrom", "issuedOn"]) {
      expect(() => parseEditedContent(without(build("hu"), key), "order", true)).toThrow(
        "value_missing",
      );
    }
    // The earlier fee comes and goes with the rates, so there the page is out of date.
    expect(() => parseEditedContent(without(build("hu"), "previousFee"), "order", true)).toThrow(
      "conflict",
    );
    expect(() => parseEditedContent(build("hu"), "order", false)).toThrow("conflict");
    expect(parseEditedContent(build("hu"), "order", true)).toEqual(build("hu"));
  });

  it("is refused when it holds anything the model does not know", () => {
    expect(() =>
      parseEditedContent({ ...build("hu"), clientRate: "7777.77" }, "order", true),
    ).toThrow("invalid_content");
  });

  it("loses control characters", () => {
    const pasted = mapInlines(build("hu"), (inlines) =>
      inlines.map((item) => (item.type === "text" ? { ...item, text: `a\u0000\u000bb` } : item)),
    );
    expect(JSON.stringify(parseEditedContent(pasted, "order", true))).not.toMatch(
      /\\u0000|\\u000b/,
    );
  });
});
