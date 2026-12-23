// @vitest-environment node
import { describe, expect, it } from "vitest";

import { inlinesToText, listInlines, type ContractLanguage } from "@/src/lib/contracts";
import { renderTypstDocument } from "@/src/server/pdf";

import { buildOrderContent } from "./order-content";
import { printContract } from "./printed";
import { orderDetails, orderValues, readZipEntry, wordText } from "./test-support";
import { renderContractWord } from "./word";

const contract = (language: ContractLanguage) => {
  const content = buildOrderContent({
    language,
    details: orderDetails,
    reference: "REF-1",
    replacesEarlierPay: true,
  });
  return {
    content,
    printed: printContract({ content, values: orderValues, language, reference: "REF-1" }),
  };
};

describe.each(["hu", "en"] as const)("the files of an order in %s", (language) => {
  const { content, printed } = contract(language);
  const pieces = listInlines(content)
    .map((inline) => inlinesToText([inline], orderValues, language).trim())
    .filter((piece) => piece.length > 1);

  it("carry every text of the editor in the Word file", async () => {
    const word = wordText(await renderContractWord(printed));
    expect(pieces.length).toBeGreaterThan(40);
    expect(pieces.filter((piece) => !word.includes(piece))).toEqual([]);
    expect(word).toContain("Őszi Űrhajós");
  });

  it("draw no box around the signatures in Word", async () => {
    const xml = readZipEntry(await renderContractWord(printed), "word/document.xml").toString();
    const borders = xml.match(/<w:tblBorders>.*?<\/w:tblBorders>/g)!;
    expect(borders.map((table) => table.includes('"single"'))).toEqual([true, true, false]);
  });

  it.runIf(process.env.RUN_TYPST_SMOKE === "1")(
    "carry every text of the editor in the PDF",
    async () => {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const pdf = await renderTypstDocument({ template: "contract", data: printed });
      const { text } = await extractText(await getDocumentProxy(new Uint8Array(pdf)), {
        mergePages: true,
      });
      // Line breaks fall where the page is full, so only the letters are compared.
      const letters = (value: string) => value.replace(/[\s\u00a0\u00ad-]+/g, "");
      expect(pieces.filter((piece) => !letters(text).includes(letters(piece)))).toEqual([]);
    },
    30_000,
  );
});

it("prints an empty line as nothing", () => {
  const printed = printContract({
    content: {
      version: 1,
      blocks: [
        {
          type: "fieldTable",
          id: "t",
          rows: [
            {
              id: "r",
              label: [{ type: "text", text: "Row" }],
              lines: [{ id: "a", bullet: true, content: [{ type: "text", text: " " }] }],
            },
          ],
        },
      ],
    },
    values: orderValues,
    language: "hu",
    reference: "REF-1",
  });
  expect(printed.blocks).toEqual([
    { type: "fieldTable", rows: [{ label: [{ text: "Row", bold: false }], lines: [] }] },
  ]);
});
