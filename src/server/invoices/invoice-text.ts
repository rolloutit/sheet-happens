import { UNSURE_NUMBER } from "@/src/server/search/files/ocr";

import { normalizeTypography } from "./invoice-number";

/** Stands between two readings of one invoice, which can both hold the same row. */
export const NEXT_READING = "\f";

/** Letters that are no accented form of another, so taking the accent off leaves them as they are. */
const LETTERS: Record<string, string> = {
  ß: "ss",
  đ: "d",
  ł: "l",
  ø: "o",
  æ: "ae",
  œ: "oe",
  ı: "i",
};

/** Lower case and without accents, in any alphabet. The signs and the line breaks stay. */
export function plainLetters(text: string) {
  return normalizeTypography(text)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[ßđłøæœı]/g, (letter) => LETTERS[letter]!);
}

/**
 * The letters `plainLetters` leaves, for use between `[` and `]`: Latin, Greek and Cyrillic. The
 * word lists repeat it hundreds of times, and with `\p{L}` they took a second to compile.
 */
export const LETTERS_LEFT = "a-z\\u00df-\\u00f6\\u00f8-\\u024f\\u0370-\\u052f";

/** ` runios it kft `: `plainLetters` with single spaces for every sign, and one at both ends. */
export function fold(text: string) {
  return ` ${plainLetters(text)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
}

/** How one amount can be written: `700000`, `700 000`, `700.000,00` and `700,000.00`. */
export function amountPattern(amount: string) {
  const [whole = "", decimals = ""] = amount.replace(/^-/, "").split(".");
  const integer = whole.replace(/^0+(?=\d)/, "");
  const cents = decimals.padEnd(2, "0").slice(0, 2);
  const grouped = integer.replace(/\B(?=(?:\d{3})+(?!\d))/g, "[ .,']?");
  const fraction =
    cents === "00" ? "(?:[.,]00?)?" : cents.endsWith("0") ? `[.,]${cents[0]}0?` : `[.,]${cents}`;
  return `${grouped}${fraction}`;
}

const DIGIT = `[\\d${UNSURE_NUMBER}]`;

/**
 * What must not stand right before and right after a number, because the number could be a part of
 * it (`1 700 000`). A number that a scan was not read surely at counts as one.
 */
export const NUMBER_STARTS = `(?<!${DIGIT}|${DIGIT}[ .,']|${DIGIT}[.,'] )`;
export const NUMBER_ENDS = `(?!${DIGIT}|[.,']${DIGIT}| \\d{3}(?!\\d)| ${UNSURE_NUMBER})`;

/** An invoice in forints is often rounded to whole ones. */
export function pricePattern(amount: string, currencyCode: string | null) {
  if (currencyCode !== "HUF") return amountPattern(amount);
  return `(?:${amountPattern(amount)}|${amountPattern(Number(amount).toFixed(0))})`;
}

/** `700000`, `700 000`, `700.000,00` and `700,000.00` are one amount. */
export function hasAmount(text: string, amount: string, currencyCode: string | null) {
  return new RegExp(`${NUMBER_STARTS}${pricePattern(amount, currencyCode)}${NUMBER_ENDS}`).test(
    text,
  );
}
