import type { PdfTextItem } from "./pdf-text";

/**
 * The "Fizetett szabadság" block of a Hungarian payslip, found by geometry. The PDF's text order is
 * scrambled (a value can come long before its label), so nothing here relies on order: a label is
 * located by its text, its value is the numeric run on the same baseline to its right.
 *
 * Pure and deterministic. Only the three leave numbers, the period and the employee's name leave
 * this module; the tax id on the name line, salary and address are never kept. The gross salary, the
 * base salary and the header with the two parties have readers of their own, `gross-salary.ts`,
 * `base-salary.ts` and `payslip-parties.ts`, each with one caller.
 */

export type PayslipLeaveFigures = {
  year: number;
  /** 1 to 12. */
  month: number;
  /** The name as printed, to be compared with the member's, never stored. */
  name: string;
  totalHalfDays: number;
  usedHalfDays: number;
  availableHalfDays: number;
};

export type PayslipLeaveParseFailure =
  | "unreadable"
  | "leave_block_missing"
  | "invalid_number"
  | "inconsistent_numbers"
  | "period_missing"
  | "name_missing";

export type PayslipLeaveParseResult =
  { ok: true; figures: PayslipLeaveFigures } | { ok: false; reason: PayslipLeaveParseFailure };

export type Fragment = { text: string; x: number; end: number; y: number };

/** Items on one baseline are within this many units of each other. */
const SAME_BASELINE = 1.5;
/** A value sits within this many units of its label's baseline. */
export const VALUE_BASELINE = 2;
/** The farthest a value may sit to the right of its label. */
export const VALUE_MAX_DISTANCE = 200;
/** Items closer than this are one word that the PDF split. */
const GLUE_GAP = 2.5;
/** How far above "Eddig felhasznált:" the "Összes:" label sits at most. */
const TOTAL_LABEL_MAX_RISE = 40;
const COLUMN_TOLERANCE = 3;

const MONTHS = [
  "január",
  "február",
  "március",
  "április",
  "május",
  "június",
  "július",
  "augusztus",
  "szeptember",
  "október",
  "november",
  "december",
];

export function normalizeText(value: string) {
  return value.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Items on the same baseline and touching are joined, so a label split into pieces is whole. */
export function buildFragments(items: readonly PdfTextItem[]): Fragment[] {
  const usable = items.filter(
    (item) => item.str.trim() !== "" && Number.isFinite(item.x) && Number.isFinite(item.y),
  );
  const byBaseline = [...usable].sort((left, right) => right.y - left.y);
  const rows: PdfTextItem[][] = [];
  let anchor = Number.NaN;
  for (const item of byBaseline) {
    if (rows.length > 0 && Math.abs(item.y - anchor) <= SAME_BASELINE) {
      rows.at(-1)!.push(item);
    } else {
      rows.push([item]);
      anchor = item.y;
    }
  }

  const fragments: Fragment[] = [];
  for (const row of rows) {
    row.sort((left, right) => left.x - right.x);
    let current: Fragment | null = null;
    for (const item of row) {
      // Padding spaces around a run are layout, not text; one space between runs is kept below.
      const text = item.str.replace(/\s+/g, " ");
      if (current && item.x - current.end <= GLUE_GAP) {
        current.text += text;
        current.end = Math.max(current.end, item.x + item.width);
      } else {
        if (current) fragments.push(current);
        current = { text, x: item.x, end: item.x + item.width, y: item.y };
      }
    }
    if (current) fragments.push(current);
  }
  return fragments.map((fragment) => ({ ...fragment, text: fragment.text.trim() }));
}

export function findLabels(fragments: readonly Fragment[], label: string) {
  return fragments.filter((fragment) => normalizeText(fragment.text) === label);
}

const NUMBER_PATTERN = /^\d+(?:[.,]\d+)?$/;

/** The value of a label: the first fragment to its right on its baseline, if it is a number. */
function readValue(fragments: readonly Fragment[], label: Fragment): string | null {
  const next = fragments
    .filter(
      (fragment) =>
        fragment !== label &&
        Math.abs(fragment.y - label.y) <= VALUE_BASELINE &&
        fragment.x >= label.end - 1 &&
        fragment.x - label.end <= VALUE_MAX_DISTANCE,
    )
    .sort((left, right) => left.x - right.x)[0];
  return next && NUMBER_PATTERN.test(next.text) ? next.text : null;
}

/** Days with an optional decimal comma, as half days; `null` unless it is a multiple of 0.5. */
export function parseDaysToHalfDays(text: string): number | null {
  if (!NUMBER_PATTERN.test(text.trim())) return null;
  const days = Number(text.trim().replace(",", "."));
  if (!Number.isFinite(days)) return null;
  const half = days * 2;
  return Number.isInteger(half) ? half : null;
}

export function readPeriod(fragments: readonly Fragment[]) {
  const matches = fragments
    .map((fragment) => {
      const match = /^(\d{4})\.\s*(\p{L}+)$/u.exec(fragment.text);
      if (!match) return null;
      const month = MONTHS.indexOf(normalizeText(match[2]!));
      return month < 0 ? null : { year: Number(match[1]), month: month + 1, y: fragment.y };
    })
    .filter((match) => match !== null)
    // The header is the highest such line on the page.
    .sort((left, right) => right.y - left.y);
  return matches[0] ?? null;
}

/** The employee line is "Name (10 digits)"; the employer's tax number has a different shape. */
export function readName(fragments: readonly Fragment[]) {
  const names = fragments
    .map((fragment) => /^(.+?)\s*\((\d{10})\)$/u.exec(fragment.text)?.[1]?.trim())
    .filter((name): name is string => Boolean(name));
  return new Set(names.map(normalizeText)).size === 1 ? names[0]! : null;
}

export function parsePayslipLeave(items: readonly PdfTextItem[]): PayslipLeaveParseResult {
  if (items.length === 0) return { ok: false, reason: "unreadable" };
  const fragments = buildFragments(items);

  const usedLabels = findLabels(fragments, "eddig felhasznált:");
  const availableLabels = findLabels(fragments, "felhasználható:");
  if (usedLabels.length !== 1 || availableLabels.length !== 1) {
    return { ok: false, reason: "leave_block_missing" };
  }
  const usedLabel = usedLabels[0]!;
  const availableLabel = availableLabels[0]!;

  // "Összes:" is also the start of other labels ("Összes levonás:"); only this exact text, in the
  // column of "Eddig felhasznált:", just above it, belongs to the leave block.
  const totalLabel = findLabels(fragments, "összes:")
    .filter(
      (fragment) =>
        Math.abs(fragment.x - usedLabel.x) <= COLUMN_TOLERANCE &&
        fragment.y > usedLabel.y &&
        fragment.y - usedLabel.y <= TOTAL_LABEL_MAX_RISE,
    )
    .sort((left, right) => left.y - usedLabel.y - (right.y - usedLabel.y))[0];
  if (!totalLabel) return { ok: false, reason: "leave_block_missing" };

  const raw = [totalLabel, usedLabel, availableLabel].map((label) => readValue(fragments, label));
  if (raw.some((value) => value === null)) return { ok: false, reason: "leave_block_missing" };
  const [totalHalfDays, usedHalfDays, availableHalfDays] = raw.map((value) =>
    parseDaysToHalfDays(value!),
  );
  if (totalHalfDays == null || usedHalfDays == null || availableHalfDays == null) {
    return { ok: false, reason: "invalid_number" };
  }
  if (totalHalfDays - usedHalfDays !== availableHalfDays) {
    return { ok: false, reason: "inconsistent_numbers" };
  }

  const period = readPeriod(fragments);
  if (!period) return { ok: false, reason: "period_missing" };
  const name = readName(fragments);
  if (!name) return { ok: false, reason: "name_missing" };

  return {
    ok: true,
    figures: {
      year: period.year,
      month: period.month,
      name,
      totalHalfDays,
      usedHalfDays,
      availableHalfDays,
    },
  };
}

/** Case, accents and spacing never decide whether two spellings of a name are the same person. */
export function normalizePersonName(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The payslip's name against the member's display name and first + last name, in both orders. */
export function payslipNameMatchesMember(
  payslipName: string,
  member: { displayName: string; firstName: string; lastName: string },
) {
  const wanted = normalizePersonName(payslipName);
  if (!wanted) return false;
  return [
    member.displayName,
    `${member.firstName} ${member.lastName}`,
    `${member.lastName} ${member.firstName}`,
  ].some((candidate) => normalizePersonName(candidate) === wanted);
}
