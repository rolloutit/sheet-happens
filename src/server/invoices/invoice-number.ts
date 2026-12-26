/** One spelling for the dashes and spaces a PDF or a keyboard can produce. */
export function normalizeTypography(text: string) {
  return text
    .replace(/[\u2010-\u2015\u2212\u00ad]/g, "-")
    .replace(/[\u00a0\u2000-\u200a\u202f]/g, " ");
}

/**
 * What two invoice numbers are compared by. Only case, spaces and the kind of dash are ignored:
 * without its other signs, `2026/1-11` would be the same number as `2026/11-1`.
 */
export function invoiceNumberKey(invoiceNumber: string) {
  return normalizeTypography(invoiceNumber).replace(/\s+/g, "").toUpperCase();
}

/** What an invoice can be told by. Every real one has a digit in it, and `no-invoice` has not. */
export function isUsableInvoiceNumber(value: string) {
  return /\d/.test(value) && !isBankAccountNumber(value);
}

const NUMBER_LABEL =
  /(?<!\p{L})(?:számla\s?(?:sorszáma?|száma?|azonosító(?:ja)?)|sorszáma?|bizonylatszám|invoice\s?(?:number|no|nr|id|#))[\s.:#]*/giu;
const NUMBER = /^[\p{L}\p{N}][\p{L}\p{N}/_.-]*/u;

/** What stands on an invoice after the words for its number. Only to suggest: it may be anything. */
export function readInvoiceNumbers(text: string) {
  const plain = normalizeTypography(text);
  const found = [...plain.matchAll(NUMBER_LABEL)].flatMap(({ 0: label, index }) => {
    const rest = plain.slice(index + label.length);
    const number = NUMBER.exec(rest)?.[0] ?? "";
    // `AB2026 NR. 0017` goes on after the space, and so does an account number in groups. A piece of
    // either is a wrong number.
    const isWhole = !/^ ?(?:n[ro]\b|\d{4}(?!\d))/i.test(rest.slice(number.length));
    return isWhole ? [number.replace(/[/_.-]+$/, "")] : [];
  });
  const isDate = (value: string) =>
    /^(?:\d{4}[.-]\d{2}[.-]\d{2}|\d{2}[./-]\d{2}[./-]\d{4})$/.test(value);
  return [...new Set(found)].filter(
    (value) => value.length > 2 && isUsableInvoiceNumber(value) && !isDate(value),
  );
}

/** How long an IBAN is there. Without it a long invoice number has the right check digits by chance. */
const IBAN_LENGTHS: Record<string, number> = {
  ...{ AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18 },
  ...{ FR: 27, GB: 22, GR: 27, HR: 21, HU: 28, IE: 22, IT: 27, LT: 20, LU: 20, LV: 21, MT: 31 },
  ...{ NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, RS: 22, SE: 24, SI: 19, SK: 24, TR: 26, UA: 29 },
};

/**
 * Whether it is a bank account number, by its check digits: an IBAN, or a Hungarian one of 24 digits, or
 * of 16 in two groups. Sixteen digits in one may be the number of an invoice.
 */
export function isBankAccountNumber(value: string) {
  const text = invoiceNumberKey(value);
  const plain = text.replace(/-/g, "");
  if (/^[A-Z]{2}\d{2}[A-Z\d]+$/.test(plain)) {
    return plain.length === IBAN_LENGTHS[plain.slice(0, 2)] && hasIbanCheck(plain);
  }
  const isHungarian = /^\d{24}$/.test(plain) || /^\d{8}-\d{8}$/.test(text);
  return isHungarian && hasHungarianCheck(plain.slice(0, 8)) && hasHungarianCheck(plain.slice(8));
}

function hasIbanCheck(iban: string) {
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (letter) =>
    String(letter.charCodeAt(0) - 55),
  );
  return BigInt(digits) % BigInt(97) === BigInt(1);
}

function hasHungarianCheck(digits: string) {
  const weights = [9, 7, 3, 1];
  const sum = [...digits].reduce(
    (total, digit, index) => total + Number(digit) * weights[index % 4]!,
    0,
  );
  return sum > 0 && sum % 10 === 0;
}
