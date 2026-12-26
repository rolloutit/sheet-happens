import { buildFragments, readPeriod, type Fragment } from "./leave-statement";
import type { PdfTextItem } from "./pdf-text";

/**
 * The header of a Hungarian payslip: who the employee and the employer are, on paper. Both stand as
 * "Name (number)" with the address on the line below. Pure, and apart from the other readers on
 * purpose: these are personal data, read for the contract documents of an admin and nothing else.
 */
export type PayslipParties = {
  year: number;
  /** 1 to 12. */
  month: number;
  employee: { name: string; taxIdentifier: string; address: string | null };
  employer: { name: string; taxNumber: string; seat: string | null } | null;
};

/** How far under the name its address is at most. */
const ADDRESS_MAX_DROP = 20;
const ADDRESS_MIN_DROP = 4;
const COLUMN_TOLERANCE = 8;
/** A Hungarian address starts with its postcode. */
const ADDRESS = /^\d{4}\s+\p{L}/u;

export function readPayslipParties(items: readonly PdfTextItem[]): PayslipParties | null {
  const fragments = buildFragments(items);
  const period = readPeriod(fragments);
  const employee = onlyMatch(fragments, /^(.+?)\s*\((\d{10})\)$/u);
  if (!period || !employee) return null;
  const employer = onlyMatch(fragments, /^(.+?)\s*\((\d{8}-\d-\d{2})\)$/u);
  // The employee's line ends where the employer's column begins.
  const columnEnd = employer && employer.x > employee.x ? employer.x - COLUMN_TOLERANCE : Infinity;

  return {
    year: period.year,
    month: period.month,
    employee: {
      name: employee.name,
      taxIdentifier: employee.number,
      address: addressUnder(fragments, employee, columnEnd),
    },
    employer: employer && {
      name: employer.name,
      taxNumber: employer.number,
      seat: addressUnder(fragments, employer, Infinity),
    },
  };
}

type Match = { name: string; number: string; x: number; y: number };

/** Null when there are two different ones: then nobody knows whose page it is. */
function onlyMatch(fragments: readonly Fragment[], pattern: RegExp): Match | null {
  const matches = fragments.flatMap(({ text, x, y }): Match[] => {
    const match = pattern.exec(text);
    return match ? [{ name: match[1]!.trim(), number: match[2]!, x, y }] : [];
  });
  return new Set(matches.map(({ name, number }) => `${name} ${number}`)).size === 1
    ? matches[0]!
    : null;
}

function addressUnder(fragments: readonly Fragment[], party: Match, columnEnd: number) {
  const below = fragments
    .filter(({ x, y }) => {
      const drop = party.y - y;
      return (
        drop >= ADDRESS_MIN_DROP &&
        drop <= ADDRESS_MAX_DROP &&
        x >= party.x - COLUMN_TOLERANCE &&
        x < columnEnd
      );
    })
    .sort((left, right) => right.y - left.y || left.x - right.x);
  const first = below[0];
  if (!first) return null;
  const line = below
    .filter(({ y }) => Math.abs(y - first.y) <= 1.5)
    .sort((left, right) => left.x - right.x)
    .map(({ text }) => text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return ADDRESS.test(line) ? line : null;
}
