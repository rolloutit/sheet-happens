import {
  renderInlines,
  type ContractContent,
  type ContractLanguage,
  type ContractValues,
  type Inline,
  type TextRun,
} from "@/src/lib/contracts";

/**
 * The document with every value in place: runs of text and nothing to decide. The Word file and the
 * PDF are both made from this, which is why they always say the same.
 */
export type PrintedLine = { bullet: boolean; runs: TextRun[] };
export type PrintedParty = {
  role: TextRun[];
  name: TextRun[];
  lines: { label: TextRun[]; runs: TextRun[] }[];
};
export type PrintedBlock =
  | { type: "title"; runs: TextRun[] }
  | { type: "parties"; parties: PrintedParty[] }
  | { type: "fieldTable"; rows: { label: TextRun[]; lines: PrintedLine[] }[] }
  | { type: "paragraph"; runs: TextRun[] }
  | { type: "numberedList"; items: PrintedLine[] }
  | { type: "signatures"; signatures: PrintedLine[][] };
export type PrintedContract = {
  language: ContractLanguage;
  reference: string;
  blocks: PrintedBlock[];
};

export function printContract(input: {
  content: ContractContent;
  values: ContractValues;
  language: ContractLanguage;
  reference: string;
}): PrintedContract {
  const { content, values, language, reference } = input;
  const runs = (inlines: Inline[]) => renderInlines(inlines, values, language);
  const lines = (list: { bullet?: boolean; content: Inline[] }[]): PrintedLine[] =>
    list
      .map((line) => ({ bullet: Boolean(line.bullet), runs: runs(line.content) }))
      // A line left empty in the editor prints as nothing, not as a lone bullet.
      .filter((line) => line.runs.some((run) => run.text.trim()));

  return {
    language,
    reference,
    blocks: content.blocks.map((block): PrintedBlock => {
      switch (block.type) {
        case "title":
        case "paragraph":
          return { type: block.type, runs: runs(block.content) };
        case "parties":
          return {
            type: "parties",
            parties: block.parties.map((party) => ({
              role: runs(party.role),
              name: runs(party.name),
              lines: party.lines.map((line) => ({
                label: runs(line.label),
                runs: runs(line.content),
              })),
            })),
          };
        case "fieldTable":
          return {
            type: "fieldTable",
            rows: block.rows.map((row) => ({ label: runs(row.label), lines: lines(row.lines) })),
          };
        case "numberedList":
          return { type: "numberedList", items: lines(block.items) };
        case "signatures":
          return { type: "signatures", signatures: block.signatures.map(lines) };
      }
    }),
  };
}
