// @vitest-environment node
import { describe, expect, it } from "vitest";

import { inlinesToText, listInlines, type ContractLanguage } from "@/src/lib/contracts";
import { renderTypstDocument } from "@/src/server/pdf";

import { buildAmendmentContent } from "./amendment-content";
import { buildOrderContent } from "./order-content";
import { printContract } from "./printed";
import { buildTerminationContent } from "./termination-content";
import {
  agreementInput,
  amendmentDetails,
  amendmentValues,
  noticeInput,
  orderDetails,
  orderValues,
  readZipEntry,
  terminationDetails,
  wordText,
} from "./test-support";
import { renderContractWord } from "./word";

const order = (language: ContractLanguage) => ({
  language,
  values: orderValues,
  content: buildOrderContent({
    ...{ language, details: orderDetails, reference: "REF-1", replacesEarlierPay: true },
  }),
});

describe.each([
  { name: "an order in Hungarian", contract: order("hu"), atLeast: 40, boxes: [true, true, false] },
  { name: "an order in English", contract: order("en"), atLeast: 40, boxes: [true, true, false] },
  {
    name: "an amendment",
    contract: {
      language: "hu" as const,
      values: amendmentValues,
      content: buildAmendmentContent(amendmentDetails),
    },
    atLeast: 35,
    boxes: [true, false],
  },
  ...[agreementInput, noticeInput].map((input) => ({
    name: input.kind,
    contract: {
      language: "hu" as const,
      values: {
        ...{ fee: null, previousFee: null, issuedOn: input.issuedOn },
        effectiveFrom: "2027-02-28",
      },
      content: buildTerminationContent(terminationDetails, input),
    },
    atLeast: 35,
    boxes: [true, false],
  })),
])("the files of $name", ({ contract, atLeast, boxes }) => {
  const { content, values, language } = contract;
  const printed = printContract({ ...contract, reference: "REF-1" });
  const pieces = listInlines(content)
    .map((inline) => inlinesToText([inline], values, language).trim())
    .filter((piece) => piece.length > 1);

  it("carry every text of the editor in the Word file", async () => {
    const word = wordText(await renderContractWord(printed));
    expect(pieces.length).toBeGreaterThan(atLeast);
    expect(pieces.filter((piece) => !word.includes(piece))).toEqual([]);
    expect(word).toContain("Őszi Űrhajós");
  });

  it("draw no box around the signatures in Word", async () => {
    const xml = readZipEntry(await renderContractWord(printed), "word/document.xml").toString();
    const borders = xml.match(/<w:tblBorders>.*?<\/w:tblBorders>/g)!;
    expect(borders.map((table) => table.includes('"single"'))).toEqual(boxes);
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
