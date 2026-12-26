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
