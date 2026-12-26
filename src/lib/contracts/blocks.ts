import { formatAmountWithCode, formatDateLabel } from "@/src/lib/formatting";

import { hungarianAmountInWords } from "./amount-in-words";
import {
  contractField,
  type ContractDetails,
  type ContractFieldKey,
  type ContractLanguage,
  type OrderFieldKey,
} from "./fields";

/**
 * A contract document as typed blocks. The editor, the Word file and the PDF are all made from
 * these, so none of the three can say something the others do not.
 */

/** Set in the pay change or the form of a termination, and only shown here: nobody can type over them. */
export const CONTRACT_VALUE_KEYS = [
  "fee",
  "feeInWords",
  "previousFee",
  "effectiveFrom",
  "issuedOn",
] as const;
export type ContractValueKey = (typeof CONTRACT_VALUE_KEYS)[number];

type Money = { amount: string; currencyCode: string };

/**
 * The amounts and dates of a document. The person's own pay, an hour on an order and a month on an
 * amendment, none on a paper that ends the employment, and nothing else: there is no field for what the client pays, so it cannot get into a
 * document.
 */
export type ContractValues = {
  fee: Money | null;
  previousFee: Money | null;
  /** The first day of the pay, or the last day of the employment. */
  effectiveFrom: string;
  issuedOn: string;
};

export type Inline =
  | { type: "text"; text: string; bold?: boolean }
  | { type: "value"; key: ContractValueKey }
  /** A detail nobody has given yet. It has to be filled before the download. */
  | { type: "gap"; field: ContractFieldKey };

export type Line = { id: string; bullet?: boolean; content: Inline[] };

/** The rows the project's terms are kept for, and the ones made from the other data. */
export const PROJECT_ROW_KEYS = [
  "projectName",
  "client",
  "duration",
  "task",
  "services",
  "handover",
  "expectedHours",
  "penalty",
  "otherTerms",
] as const;
export type ProjectRowKey = (typeof PROJECT_ROW_KEYS)[number];
export const FIXED_ROW_KEYS = [
  "framework",
  "companyContact",
  "contractorContact",
  "fee",
  "issuedOn",
] as const;
export type RowKey = ProjectRowKey | (typeof FIXED_ROW_KEYS)[number];

/** A row without a key was added by hand. */
export type FieldRow = { id: string; key?: RowKey; label: Inline[]; lines: Line[] };
export type PartyLine = { id: string; label: Inline[]; content: Inline[] };
export type Party = { role: Inline[]; name: Inline[]; lines: PartyLine[] };

export type ContractBlock =
  | { type: "title"; id: string; content: Inline[] }
  | { type: "parties"; id: string; parties: [Party, Party] }
  | { type: "fieldTable"; id: string; rows: FieldRow[] }
  | { type: "paragraph"; id: string; content: Inline[] }
  /** The numbers are made when it is shown, so the points can be moved and taken out. */
  | { type: "numberedList"; id: string; items: Line[] }
  | { type: "signatures"; id: string; signatures: [Line[], Line[]] };

export type ContractContent = { version: 1; blocks: ContractBlock[] };

export const text = (value: string, bold?: boolean): Inline =>
  bold ? { type: "text", text: value, bold } : { type: "text", text: value };

const LOCALES: Record<ContractLanguage, string> = { hu: "hu-HU", en: "en-GB" };

/** The text of a linked value, or an empty one when the document has no such value. */
export function formatContractValue(
  key: ContractValueKey,
  values: ContractValues,
  language: ContractLanguage,
) {
  const locale = LOCALES[language];
  if (key === "feeInWords") {
    // Only the Hungarian amendment has it.
    return values.fee ? hungarianAmountInWords(values.fee.amount, values.fee.currencyCode) : "";
  }
  if (key === "fee" || key === "previousFee") {
    const money = values[key];
    return money ? formatAmountWithCode(money.amount, money.currencyCode, locale) : "";
  }
  return formatDateLabel(values[key], locale, { style: "long" });
}

/** How a detail reads inside a sentence. */
export function formatContractDetail(
  field: ContractFieldKey,
  value: string,
  language: ContractLanguage,
) {
  const { kind } = contractField(field);
  if (kind === "socialSecurityNumber") return value.replace(/(\d{3})(?=\d)/g, "$1 ");
  if (kind === "date") return formatDateLabel(value, LOCALES[language], { style: "long" });
  if (field === "contractor.vatAdded") {
    if (value !== "yes") return "";
    return language === "hu" ? " + áfa" : " + VAT";
  }
  return value;
}

/** Applies a change to every run of text, wherever it stands in the document. */
export function mapInlines(
  content: ContractContent,
  change: (inlines: Inline[]) => Inline[],
): ContractContent {
  const lines = (list: Line[]) => list.map((line) => ({ ...line, content: change(line.content) }));

  return {
    ...content,
    blocks: content.blocks.map((block): ContractBlock => {
      switch (block.type) {
        case "title":
        case "paragraph":
          return { ...block, content: change(block.content) };
        case "numberedList":
          return { ...block, items: lines(block.items) };
        case "parties":
          return {
            ...block,
            parties: block.parties.map((party) => ({
              role: change(party.role),
              name: change(party.name),
              lines: party.lines.map((line) => ({
                ...line,
                label: change(line.label),
                content: change(line.content),
              })),
            })) as [Party, Party],
          };
        case "fieldTable":
          return {
            ...block,
            rows: block.rows.map((row) => ({
              ...row,
              label: change(row.label),
              lines: lines(row.lines),
            })),
          };
        case "signatures":
          return { ...block, signatures: block.signatures.map(lines) as [Line[], Line[]] };
      }
    }),
  };
}

export function listInlines(content: ContractContent): Inline[] {
  const all: Inline[] = [];
  mapInlines(content, (inlines) => {
    all.push(...inlines);
    return inlines;
  });
  return all;
}

/** The details the text still waits for, each once, in the order they appear. */
export function listGaps(content: ContractContent): ContractFieldKey[] {
  return [
    ...new Set(listInlines(content).flatMap((item) => (item.type === "gap" ? [item.field] : []))),
  ];
}

export function hasValue(content: ContractContent, key: ContractValueKey) {
  return listInlines(content).some((item) => item.type === "value" && item.key === key);
}

/** Puts the details that have been given since into the gaps, and leaves the rest open. */
export function fillGaps(
  content: ContractContent,
  details: ContractDetails,
  language: ContractLanguage,
): ContractContent {
  const known = (field: ContractFieldKey) =>
    details[field] || contractField(field).required ? details[field] || null : "";

  // A text of several lines becomes several lines, which only a field table can hold.
  const expanded: ContractContent = {
    ...content,
    blocks: content.blocks.map((block) =>
      block.type === "fieldTable"
        ? {
            ...block,
            rows: block.rows.map((row) => ({
              ...row,
              lines: row.lines.flatMap((line) => {
                const only = line.content.length === 1 ? line.content[0] : null;
                const value = only?.type === "gap" ? known(only.field) : null;
                return value ? detailLines(value, line) : [line];
              }),
            })),
          }
        : block,
    ),
  };

  return mapInlines(expanded, (inlines) =>
    inlines.flatMap((item): Inline[] => {
      const value = item.type === "gap" ? known(item.field) : null;
      if (item.type !== "gap" || value === null) return [item];
      const filled = formatContractDetail(item.field, value, language);
      return filled ? [text(filled)] : [];
    }),
  );

  function detailLines(value: string, line: Line): Line[] {
    const gap = line.content[0] as Extract<Inline, { type: "gap" }>;
    return splitLines(value).map((part, index) => ({
      ...line,
      id: index === 0 ? line.id : `${line.id}-${index}`,
      content: [text(formatContractDetail(gap.field, part, language))],
    }));
  }
}

export function splitLines(value: string) {
  return value
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export type TextRun = { text: string; bold: boolean };

/** What a run of text prints. A gap prints nothing: a document with one is never made. */
export function renderInlines(
  inlines: readonly Inline[],
  values: ContractValues,
  language: ContractLanguage,
): TextRun[] {
  return inlines.flatMap((item) => {
    if (item.type === "gap") return [];
    if (item.type === "value") {
      return [{ text: formatContractValue(item.key, values, language), bold: true }];
    }
    return item.text ? [{ text: item.text, bold: Boolean(item.bold) }] : [];
  });
}

export function inlinesToText(
  inlines: readonly Inline[],
  values: ContractValues,
  language: ContractLanguage,
) {
  return renderInlines(inlines, values, language)
    .map((run) => run.text)
    .join("");
}

const PROJECT_ROW_FIELDS = {
  projectName: { hu: "project.nameHu", en: "project.nameEn" },
  client: { hu: "project.clientName", en: "project.clientName" },
  duration: { hu: "project.durationHu", en: "project.durationEn" },
  task: { hu: "project.taskHu", en: "project.taskEn" },
  services: { hu: "project.servicesHu", en: "project.servicesEn" },
  handover: { hu: "project.handoverHu", en: "project.handoverEn" },
  expectedHours: { hu: "project.expectedHoursHu", en: "project.expectedHoursEn" },
  penalty: { hu: "project.penaltyHu", en: "project.penaltyEn" },
  otherTerms: { hu: "project.otherTermsHu", en: "project.otherTermsEn" },
} as const satisfies Record<ProjectRowKey, Record<ContractLanguage, OrderFieldKey>>;

/** What "keep for next time" saves: the text of the project's own rows, as the form would hold it. */
export function projectTermsOf(content: ContractContent, language: ContractLanguage) {
  const terms: Partial<Record<OrderFieldKey, string>> = {};
  for (const block of content.blocks) {
    if (block.type !== "fieldTable") continue;
    for (const row of block.rows) {
      if (!row.key || !(row.key in PROJECT_ROW_FIELDS)) continue;
      const value = row.lines
        .map((line) => line.content.map((item) => (item.type === "text" ? item.text : "")).join(""))
        .map((line) => line.trim())
        .filter(Boolean)
        .join("\n");
      if (value) terms[PROJECT_ROW_FIELDS[row.key as ProjectRowKey][language]] = value;
    }
  }
  return terms;
}
