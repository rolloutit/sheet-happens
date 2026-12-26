import { checkInvoiceDates } from "./invoice-dates";
import { checkInvoiceItems, type InvoicedHours } from "./invoice-items";
import { isBankAccountNumber, normalizeTypography } from "./invoice-number";
import { fold, hasAmount, plainLetters } from "./invoice-text";

/** `unknown`: the app has nothing to compare with, which is not the same as a fault on the invoice. */
export type InvoiceFactStatus = "found" | "missing" | "unknown";

export type InvoiceParty = {
  name: string | null;
  address: string | null;
  taxNumber: string | null;
};

export type InvoicePartyChecks = Record<keyof InvoiceParty, InvoiceFactStatus>;

export type InvoiceTextChecks = {
  buyer: InvoicePartyChecks;
  seller: InvoicePartyChecks;
  invoiceNumber: InvoiceFactStatus;
  amount: InvoiceFactStatus;
  issueDate: InvoiceFactStatus;
  /** Also `found` when the invoice was issued in the month of the work, and needs no other date. */
  performanceDate: InvoiceFactStatus;
  service: InvoiceFactStatus;
  hours: InvoiceFactStatus;
  hourlyRate: InvoiceFactStatus;
  /** The hours are not there, only one unit and the total. */
  isLumpSum: boolean;
};

/**
 * Whether the text of an invoice holds what it should. It only says that a value is *somewhere* on
 * the invoice, not that it stands in the right box, and where it cannot tell it says `missing`: a
 * needless second look costs less than a wrong invoice that was called right.
 */
export function checkInvoiceText(
  rawText: string,
  expected: {
    buyer: InvoiceParty;
    seller: InvoiceParty;
    invoiceNumber: string;
    /** The timesheet's total: what the invoice says before VAT. */
    amount: string | null;
    currencyCode: string | null;
    /** The month of the timesheet, as `2026-10-01` and `2026-10-31`. */
    period: { start: string; end: string };
    totalMinutes: number | null;
    /** The hours of the timesheet by project and rate. */
    hours: InvoicedHours[];
  },
): InvoiceTextChecks {
  const plain = plainLetters(rawText);

  return {
    ...checkInvoiceIdentity(rawText, expected),
    // One given by mistake is on the invoice too.
    ...(isBankAccountNumber(expected.invoiceNumber) && { invoiceNumber: "missing" as const }),
    ...checkInvoiceDates(plain, expected),
    ...checkInvoiceItems(plain, expected),
  };
}

/** The part of the checks that tells which invoice it is. */
export function checkInvoiceIdentity(
  rawText: string,
  expected: Pick<
    Parameters<typeof checkInvoiceText>[1],
    "buyer" | "seller" | "invoiceNumber" | "amount" | "currencyCode"
  >,
): Pick<InvoiceTextChecks, "buyer" | "seller" | "invoiceNumber" | "amount"> {
  const text = normalizeTypography(rawText);

  return {
    buyer: checkParty(text, expected.buyer),
    seller: checkParty(text, expected.seller),
    invoiceNumber: hasInvoiceNumber(text, expected.invoiceNumber) ? "found" : "missing",
    amount: check(expected.amount, (amount) => hasAmount(text, amount, expected.currencyCode)),
  };
}

function checkParty(text: string, party: InvoiceParty): InvoicePartyChecks {
  const words = fold(text);

  return {
    name: check(party.name, (name) => words.includes(withoutLegalForm(fold(name)))),
    address: check(party.address, (address) => hasAddress(words, address)),
    taxNumber: check(party.taxNumber, (taxNumber) => hasTaxNumber(text, taxNumber)),
  };
}

function check(expected: string | null, isThere: (value: string) => boolean): InvoiceFactStatus {
  const value = expected?.trim();
  if (!value) return "unknown";
  return isThere(value) ? "found" : "missing";
}

const LEGAL_FORM =
  / (?:kft|korlatolt felelossegu tarsasag|bt|beteti tarsasag|zrt|nyrt|kkt|e ?v|egyeni vallalkozo|ltd|limited|llc|inc|gmbh) $/;

/** The same company is `Kft.` on one invoice and written out, or `Ltd.`, on another. */
function withoutLegalForm(name: string) {
  const short = name.replace(LEGAL_FORM, " ");
  return short.trim().length >= 3 ? short : name;
}

/** Left out of the comparison: every invoicing program shortens these in its own way. */
const STREET_WORDS = new Set(
  "utca utja ut ter tere korut krt setany koz sor fasor ker kerulet street road avenue".split(" "),
);

/** The postal code, the town, the street and the house number; not the floor and the door. */
function hasAddress(words: string, address: string) {
  const parts: string[] = [];
  let named = false;

  for (const token of fold(address).trim().split(" ")) {
    const digits = /^\d+/.exec(token)?.[0];
    if (digits) {
      parts.push(digits);
      if (named) break;
    } else if (token.length > 2 && !STREET_WORDS.has(token) && !/^[ivxl]+$/.test(token)) {
      parts.push(token);
      named = true;
    }
  }

  return (
    parts.length > 0 &&
    parts.every((part) =>
      /^\d/.test(part)
        ? new RegExp(`(?<!\\d)${part}(?!\\d)`).test(words)
        : words.includes(` ${part} `),
    )
  );
}

/**
 * A Hungarian number is known by its first eight digits: `12345678-2-42` on the contract is
 * `HU12345678` on an EU invoice, and the last digits change when the company moves.
 */
function hasTaxNumber(text: string, taxNumber: string) {
  const compact = normalizeTypography(taxNumber).replace(/[^\p{L}\p{N}]/gu, "");
  // An order takes any text for a tax number, a lone dash too.
  if (!compact) return false;
  const hungarian = /^(?:HU)?(\d{8})(?:\d{3})?$/i.exec(compact)?.[1];
  if (hungarian) return new RegExp(`(?<!\\d)${hungarian}(?:\\d{3})?(?!\\d)`).test(text);

  return new RegExp(
    `(?<![\\p{L}\\p{N}])${[...compact].join("[ .\\-/]?")}(?![\\p{L}\\p{N}])`,
    "iu",
  ).test(text);
}

/** The whole number and not a piece of a longer one: `2026/1` is not on an invoice `AB-2026/1`. */
export function hasInvoiceNumber(text: string, invoiceNumber: string) {
  const parts = normalizeTypography(invoiceNumber).match(/[\p{L}\p{N}]+|[^\p{L}\p{N}\s]/gu) ?? [];
  if (parts.length === 0) return false;
  const pattern = parts.map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("\\s?");

  return new RegExp(
    `(?<![\\p{L}\\p{N}]|[\\p{L}\\p{N}][-/])${pattern}(?![\\p{L}\\p{N}]|[-/][\\p{L}\\p{N}])`,
    "iu",
  ).test(text);
}
