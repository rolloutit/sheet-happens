import { readFile } from "node:fs/promises";

import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun as WordRun,
  WidthType,
  type ISectionOptions,
} from "docx";

import type { TextRun } from "@/src/lib/contracts";
import { resolveOrgLogoFile } from "@/src/server/pdf/org-logo";

import type { PrintedBlock, PrintedContract, PrintedLine, PrintedParty } from "./printed";

/** Lengths in twentieths of a point, as Word counts them: A4 with 2 cm margins. */
const PAGE = { width: 11906, height: 16838, margin: 1134 };
const TEXT_WIDTH = PAGE.width - 2 * PAGE.margin;
const LABEL_WIDTH = 3000;
const HALF = Math.floor(TEXT_WIDTH / 2);
const MUTED = "5B6266";
const CLAUSES = "clauses";

const line = { style: BorderStyle.SINGLE, size: 4, color: "C9C2B6" };
const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const boxed = { top: line, bottom: line, left: line, right: line };
const open = { top: none, bottom: none, left: none, right: none };
const cellMargins = { top: 80, bottom: 80, left: 110, right: 110 };

export async function renderContractWord(contract: PrintedContract): Promise<Buffer> {
  const logo = await readLogo();
  const children: ISectionOptions["children"] = [
    ...(logo ? [new Paragraph({ children: [logo], spacing: { after: 200 } })] : []),
    ...contract.blocks.flatMap(block),
  ];

  return Packer.toBuffer(
    new Document({
      title: contract.reference,
      // The library would sign the file with its own name.
      creator: "",
      lastModifiedBy: "",
      styles: {
        default: {
          document: {
            run: {
              font: "Arial",
              size: 19,
              language: { value: contract.language === "hu" ? "hu-HU" : "en-GB" },
            },
            paragraph: { spacing: { after: 60, line: 264 } },
          },
        },
      },
      numbering: {
        config: [
          {
            reference: CLAUSES,
            levels: [
              {
                level: 0,
                format: LevelFormat.DECIMAL,
                text: "%1.",
                style: { paragraph: { indent: { left: 420, hanging: 420 } } },
              },
            ],
          },
        ],
      },
      sections: [
        {
          properties: {
            page: {
              size: { width: PAGE.width, height: PAGE.height },
              margin: {
                top: PAGE.margin,
                bottom: PAGE.margin,
                left: PAGE.margin,
                right: PAGE.margin,
              },
            },
          },
          footers: {
            default: new Footer({
              children: [
                new Paragraph({
                  alignment: AlignmentType.RIGHT,
                  children: [
                    new WordRun({
                      children: [
                        `${contract.reference} · `,
                        PageNumber.CURRENT,
                        " / ",
                        PageNumber.TOTAL_PAGES,
                      ],
                      size: 15,
                      color: MUTED,
                    }),
                  ],
                }),
              ],
            }),
          },
          children,
        },
      ],
    }),
  );
}

function block(item: PrintedBlock): (Paragraph | Table)[] {
  switch (item.type) {
    case "title":
      return [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 240 },
          children: runs(item.runs, { size: 28, bold: true }),
        }),
      ];
    case "parties":
      return [
        table(
          [HALF, HALF],
          [new TableRow({ children: item.parties.map((party) => cell(HALF, partyLines(party))) })],
        ),
        gap(),
      ];
    case "fieldTable":
      return [
        table(
          [LABEL_WIDTH, TEXT_WIDTH - LABEL_WIDTH],
          item.rows.map(
            (row) =>
              new TableRow({
                children: [
                  cell(LABEL_WIDTH, [new Paragraph({ children: runs(row.label, { bold: true }) })]),
                  cell(TEXT_WIDTH - LABEL_WIDTH, paragraphs(row.lines)),
                ],
              }),
          ),
        ),
        gap(),
      ];
    case "paragraph":
      return [new Paragraph({ children: runs(item.runs), spacing: { after: 160 } })];
    case "numberedList":
      return [
        gap(),
        ...item.items.map(
          (entry) =>
            new Paragraph({
              children: runs(entry.runs),
              numbering: { reference: CLAUSES, level: 0 },
              spacing: { after: 140 },
            }),
        ),
        gap(),
      ];
    case "signatures":
      return [
        gap(700),
        table(
          [HALF, HALF],
          [
            new TableRow({
              // A signature on another page than its name is worth little.
              cantSplit: true,
              children: item.signatures.map((signature) =>
                cell(
                  HALF,
                  [
                    new Paragraph({
                      alignment: AlignmentType.CENTER,
                      children: [new WordRun({ text: "_".repeat(32), color: MUTED })],
                    }),
                    ...signature.map(
                      (entry) =>
                        new Paragraph({
                          alignment: AlignmentType.CENTER,
                          children: runs(entry.runs),
                        }),
                    ),
                  ],
                  open,
                ),
              ),
            }),
          ],
          open,
        ),
      ];
  }
}

function partyLines(party: PrintedParty) {
  return [
    new Paragraph({ children: runs(party.role, { color: MUTED }) }),
    new Paragraph({ children: runs(party.name, { bold: true, size: 22 }) }),
    ...party.lines.map(
      (entry) =>
        new Paragraph({
          children: [
            ...runs(entry.label, { color: MUTED }),
            new WordRun({ text: ": ", color: MUTED }),
            ...runs(entry.runs),
          ],
        }),
    ),
  ];
}

/** Word calls a cell without a paragraph a broken file. */
function paragraphs(lines: PrintedLine[]) {
  if (lines.length === 0) return [new Paragraph({})];
  return lines.map(
    (entry) =>
      new Paragraph({
        children: runs(entry.runs),
        ...(entry.bullet ? { bullet: { level: 0 } } : {}),
      }),
  );
}

function runs(list: TextRun[], style: { size?: number; bold?: boolean; color?: string } = {}) {
  return list.map((run) => new WordRun({ text: run.text, ...style, bold: style.bold || run.bold }));
}

/** The borders are on the cells as well: without these some programs draw black ones of their own. */
function table(
  columnWidths: number[],
  rows: TableRow[],
  borders: typeof boxed | typeof open = boxed,
) {
  return new Table({
    columnWidths,
    layout: TableLayoutType.FIXED,
    width: { size: columnWidths.reduce((sum, width) => sum + width, 0), type: WidthType.DXA },
    borders: { ...borders, insideHorizontal: borders.top, insideVertical: borders.left },
    rows,
  });
}

function cell(
  width: number,
  children: Paragraph[],
  borders: typeof boxed | typeof open = boxed,
): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    margins: cellMargins,
    borders,
    children,
  });
}

function gap(before = 0) {
  return new Paragraph({ spacing: { before, after: 120 }, children: [] });
}

/** The letterhead logo of the PDFs, when it is a PNG: the size has to be known to place it. */
async function readLogo() {
  const file = resolveOrgLogoFile();
  if (!file?.target.endsWith(".png")) return null;
  const data = await readFile(file.source).catch(() => null);
  if (!data || data.length < 24) return null;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (!width || !height) return null;

  const shown = 28;
  return new ImageRun({
    type: "png",
    data,
    transformation: { width: Math.round((width / height) * shown), height: shown },
  });
}
