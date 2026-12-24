import { UNSURE_NUMBER } from "@/src/server/search/files/ocr";

import type { InvoiceFactStatus } from "./invoice-checks";
import {
  amountPattern,
  hasAmount,
  LETTERS_LEFT,
  NEXT_READING,
  NUMBER_ENDS,
  NUMBER_STARTS,
  plainLetters,
  pricePattern,
} from "./invoice-text";
import { words } from "./invoice-words";

export type InvoicedHours = { projectId: string; minutes: number; hourlyRate: string };

type Expected = {
  buyer: { name: string | null };
  seller: { name: string | null };
  amount: string | null;
  currencyCode: string | null;
  totalMinutes: number | null;
  hours: InvoicedHours[];
};

/** Between two things that belong together: signs only. */
const SIGNS = `[^${LETTERS_LEFT}\\d${UNSURE_NUMBER}]`;
/** Between two columns of one row: a unit, a currency, but no other number and no `100.30`. */
const COLUMNS = `(?![.,':]\\d)[^\\d${UNSURE_NUMBER}]{1,40}`;

/**
 * What was invoiced: a named service, with the hours and the hourly rate of the timesheet. The hours
 * are right in total and by project too. A bare `100` can be anything, so it counts as hours only
 * beside a word for hours or beside the rate.
 */
export function checkInvoiceItems(
  text: string,
  expected: Expected,
): {
  service: InvoiceFactStatus;
  hours: InvoiceFactStatus;
  hourlyRate: InvoiceFactStatus;
  isLumpSum: boolean;
} {
  const { amount, currencyCode, totalMinutes, hours: lines } = expected;
  const rates = [...new Set(lines.map((line) => line.hourlyRate))];
  const splits = [
    ...(totalMinutes ? [[totalMinutes]] : []),
    minutesBy(lines, (line) => line.projectId),
    minutesBy(lines, (line) => `${line.projectId} ${line.hourlyRate}`),
  ].filter((split) => split.length > 0);

  const hasHours = splits.some((split) =>
    split.every(
      (minutes) =>
        countHours(text, minutes, rates, currencyCode) >=
        split.filter((other) => other === minutes).length,
    ),
  );
  const hasRate = (rate: string) =>
    hasMoney(text, rate, currencyCode) ||
    splits.flat().some((minutes) => hoursWithRate(minutes, [rate], currencyCode).test(text));

  return {
    service: namesService(text, expected) ? "found" : "missing",
    hours: splits.length === 0 ? "unknown" : hasHours ? "found" : "missing",
    hourlyRate: rates.length === 0 ? "unknown" : rates.every(hasRate) ? "found" : "missing",
    isLumpSum:
      splits.length > 0 && !hasHours && amount !== null && hasOneUnit(text, amount, currencyCode),
  };
}

function minutesBy(lines: InvoicedHours[], key: (line: InvoicedHours) => string) {
  const sums = new Map<string, number>();
  for (const line of lines) sums.set(key(line), (sums.get(key(line)) ?? 0) + line.minutes);
  return [...sums.values()].filter((minutes) => minutes > 0);
}

/** `168.5`, `168,50` and `168:30`. */
function hoursPattern(minutes: number) {
  const whole = String(Math.floor(minutes / 60)).replace(/\B(?=(?:\d{3})+(?!\d))/g, "[ .,']?");
  const rest = minutes % 60;
  const clock = `:${String(rest).padStart(2, "0")}(?::00)?`;
  if (rest === 0) return `${whole}(?:[.,]0{1,3}|${clock})?`;

  const fractions = [2, 3, 4].flatMap((digits) => [
    (rest / 60).toFixed(digits).slice(2),
    String(Math.floor((rest / 60) * 10 ** digits + 1e-9)).padStart(digits, "0"),
  ]);
  const written = new Set(fractions.map((fraction) => fraction.replace(/0+$/, "")));
  return `${whole}(?:[.,](?:${[...written].join("|")})0*|${clock})`;
}

function countHours(text: string, minutes: number, rates: string[], currencyCode: string | null) {
  const value = hoursPattern(minutes);
  const whole = Math.floor(minutes / 60);
  const rest = minutes % 60;
  // `168 h 30 min` and `168h30`. In `168 h 30 EUR` the 30 is the rate.
  const inWords =
    `${whole}\\s?${words.hours}(?:${SIGNS}{0,3}${rest}\\s?${words.minutes}|` +
    `${String(rest).padStart(2, "0")}(?![\\d.,]))`;
  const forms = [
    `${NUMBER_STARTS}${value}${SIGNS}{0,4}${words.hours}`,
    `${words.hours}${SIGNS}{0,6}${value}${NUMBER_ENDS}`,
    ...(rest > 0 ? [`${NUMBER_STARTS}${inWords}`] : []),
    ...(rates.length > 0 ? [hoursWithRate(minutes, rates, currencyCode).source] : []),
  ];
  // A scan is read twice, and the same row in both readings is still one row.
  const pattern = new RegExp(forms.join("|"), "gu");
  return Math.max(...text.split(NEXT_READING).map((part) => [...part.matchAll(pattern)].length));
}

/**
 * `168 16 000`, `168 h x 16,000` and `16 000 Ft x 168`: beside the rate, a number is the hours. The
 * price of the hours tells where the rate ends in `70 10 000 700 000`.
 */
function hoursWithRate(minutes: number, rates: string[], currencyCode: string | null) {
  const hours = hoursPattern(minutes);
  const forms = rates.flatMap((rate) => {
    const price = pricePattern(((minutes / 60) * Number(rate)).toFixed(2), currencyCode);
    return [
      `${hours}${COLUMNS}${amountPattern(rate)}(?:${NUMBER_ENDS}|${COLUMNS}${price}(?!\\d))`,
      `${amountPattern(rate)}${COLUMNS}${hours}${NUMBER_ENDS}`,
    ];
  });
  return new RegExp(`${NUMBER_STARTS}(?:${forms.join("|")})`, "u");
}

function currencyPattern(currencyCode: string | null) {
  const code = currencyCode ? `|${currencyCode.toLowerCase()}` : "";
  return `(?:\\p{Sc}|(?<![${LETTERS_LEFT}])(?:ft|euro?|lei|zl|kc|din|kr|fr|лв|грн${code})(?![${LETTERS_LEFT}]))`;
}

/** A rate can be as short as `30`, so it needs its currency beside it. */
function hasMoney(text: string, amount: string, currencyCode: string | null) {
  const value = amountPattern(amount);
  const currency = currencyPattern(currencyCode);
  return new RegExp(
    `${NUMBER_STARTS}${value}${SIGNS}{0,3}${currency}|${currency}${SIGNS}{0,3}${value}${NUMBER_ENDS}`,
    "u",
  ).test(text);
}

const HAS_HOURS = new RegExp(`\\d${SIGNS}{0,4}${words.hours}|${words.hours}${SIGNS}{0,6}\\d`, "u");

/**
 * `1 db 700 000` and `1 9 626.25`. With only a space between them, `1 700 000` is one number, unless
 * the total follows once more, as the price of the unit and of the row.
 */
function hasOneUnit(text: string, amount: string, currencyCode: string | null) {
  // Then the hours are wrong, not left out, and the `1` is that of a page or of an address.
  if (HAS_HOURS.test(text)) return false;
  const price = pricePattern(amount, currencyCode);
  return new RegExp(
    `${NUMBER_STARTS}(?<!/)1(?!/)(?:[.,]0{1,3})?` +
      `(?:(?! \\d{3}(?!\\d))${COLUMNS}${price}${NUMBER_ENDS}| ${price}${COLUMNS}${price}(?!\\d))`,
    "u",
  ).test(text);
}

/** How far the price can stand after the name of the service. */
const SAME_ITEM = 160;

/**
 * Whether a kind of work is named beside a price. `Software` is in the name of many a contractor, so
 * the names of companies do not count.
 */
function namesService(text: string, { buyer, seller, amount, currencyCode }: Expected) {
  let items = text;
  for (const { name } of [buyer, seller]) {
    const parts = plainLetters(name ?? "").match(/[\p{L}\p{N}]+/gu);
    if (parts) items = items.replace(new RegExp(parts.join(`[^${LETTERS_LEFT}\\d]+`), "gu"), " ");
  }

  const currency = currencyPattern(currencyCode);
  const price = new RegExp(`\\d${SIGNS}{0,4}${currency}|${currency}${SIGNS}{0,4}\\d`, "u");
  const isCompany = new RegExp(
    `^(?:[^${LETTERS_LEFT}\\d]+[${LETTERS_LEFT}]+){0,2}?[^${LETTERS_LEFT}\\d]+${words.legalForms}`,
    "u",
  );

  return [...items.matchAll(new RegExp(words.services, "gu"))].some((match) => {
    const rest = items.slice(match.index + match[0].length);
    if (isCompany.test(rest)) return false;
    const item = rest.slice(0, SAME_ITEM);
    return price.test(item) || (amount !== null && hasAmount(item, amount, currencyCode));
  });
}
