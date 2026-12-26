import type { InvoiceFactStatus } from "./invoice-checks";
import { LETTERS_LEFT, plainLetters } from "./invoice-text";
import { words } from "./invoice-words";

/** `03/11/2026` can be two days, so a date is every day it can mean, as `2026-11-03`. */
type FoundDate = { start: number; end: number; days: string[]; isRange: boolean };

const SIGN = "\\s?[-./]\\s?";
const YEAR = "20\\d\\d";
const DAY = "\\d{1,2}(?:st|nd|rd|th|er|\\.|-?(?:j?en|an))?";
const OF = "(?:\\s|[.,'-]|de\\s|del\\s)*";
const DAYS = `(?:\\d{1,2}\\.?\\s?-\\s?)?${DAY}`;

const DATE_FORMS = [
  `(?<y>${YEAR})${SIGN}(?<m>\\d{1,2})${SIGN}(?<d>\\d{1,2})`,
  `(?<a>\\d{1,2})${SIGN}(?<b>\\d{1,2})${SIGN}(?<y>${YEAR}|[2-4]\\d)`,
  `(?<days>${DAYS})${OF}(?<name>[${LETTERS_LEFT}]{3,})${OF}(?<y>${YEAR}|[2-4]\\d)`,
  `(?<name>[${LETTERS_LEFT}]{3,})${OF}(?<days>${DAYS})${OF}(?<y>${YEAR})`,
  `(?<y>${YEAR})${OF}(?<name>[${LETTERS_LEFT}]{3,})${OF}(?<days>${DAYS})`,
  // Vietnamese: `07 tháng (month) 11 năm (year) 2026`.
  `(?<d>\\d{1,2}) thang\\D{1,12}(?<m>\\d{1,2}) nam\\D{1,12}(?<y>${YEAR})`,
].map((form) => new RegExp(`(?<![\\d]|\\d[-./])${form}(?!\\d|[-/]\\d{3})`, "gu"));

function findDates(text: string): FoundDate[] {
  const dates: FoundDate[] = [];

  for (const form of DATE_FORMS) {
    for (const match of text.matchAll(form)) {
      const { y, m, d, a, b, name, days: dayText } = match.groups!;
      const year = y!.length === 2 ? `20${y}` : y!;
      const day = dayText?.match(/\d+/g)?.at(-1) ?? d;
      const days = name
        ? monthsNamed(name).map((month) => toDay(year, month, Number(day)))
        : a
          ? [toDay(year, Number(b), Number(a)), toDay(year, Number(a), Number(b))]
          : [toDay(year, Number(m), Number(day))];
      const real = [...new Set(days.filter((value) => value !== null))];
      const start = match.index;
      const end = start + match[0].length;
      if (real.length === 0 || dates.some((date) => start < date.end && date.start < end)) continue;
      dates.push({ start, end, days: real, isRange: /\d\D*-\s?\d/.test(dayText ?? "") });
    }
  }

  dates.sort((one, other) => one.start - other.start);
  dates.forEach((date, index) => {
    const next = dates[index + 1];
    if (next && RANGE.test(text.slice(date.end, next.start))) date.isRange = next.isRange = true;
    // `01.10.-31.10.2026` and `2026.10.01-31.`
    if (
      /(?<![\d./-])\d{1,2}\.(?:\s?\d{1,2}\.)?\s?-\s?$/.test(text.slice(0, date.start).slice(-12))
    ) {
      date.isRange = true;
    }
    if (/^\s?-\s?\d{1,2}(?![\d./-]\d)/.test(text.slice(date.end))) date.isRange = true;
  });
  return dates;
}

const RANGE =
  /^[\s.]*(?:-|~|to|until|till|through|bis|au|al|a|ate|tot|til|till|do|pana la|до|по|-?t[ou]l)[\s-]*(?:zum|the)?\s*$/;

function monthsNamed(name: string) {
  return words.months.flatMap((month, index) => (month.test(name) ? [index + 1] : []));
}

function toDay(year: string, month: number, day: number) {
  const value = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

type Kind = "issue" | "performance" | "due" | "any";
type Label = { start: number; end: number; kind: Kind };

const LABEL = new RegExp(
  `(?<due>${words.dueDate})|(?<performance>${words.performanceDate})|` +
    `(?<issue>${words.issueDate})|(?<period>${words.anyPeriod})|(?<any>${words.anyDate})`,
  "gu",
);

const ON_RECEIPT = /^(?:payment )?due (?:up)?on receipt/;
const STANDS_ALONE = /(?:^|\n|[^\p{L}\s])\s*$/u;

function findLabels(text: string): Label[] {
  const labels: Label[] = [];
  for (const match of text.matchAll(LABEL)) {
    const [name] = Object.entries(match.groups!).find(([, value]) => value)!;
    const start = match.index;
    // The date of an order or of a contract is not the invoice's, nor is any period that of the work.
    if (
      (name === "any" || name === "period") &&
      !STANDS_ALONE.test(text.slice(Math.max(start - 20, 0), start))
    ) {
      continue;
    }
    if (name === "due" && ON_RECEIPT.test(text.slice(start, start + 40))) continue;
    const kind = name === "period" ? "performance" : (name as Kind);
    labels.push({ start, end: start + match[0].length, kind });
  }
  return labels;
}

/** Farther than this from the last label or date, a date belongs to something else. */
const MAX_GAP = 80;

/**
 * Which date belongs to which label. A PDF often gives a row of labels first and then the row of
 * their dates, so a run of labels is matched with the run of dates that follows it.
 */
function readDates(text: string) {
  const dates = findDates(text);
  const items = [
    ...findLabels(text).filter(
      (label) => !dates.some((date) => label.start < date.end && date.start < label.end),
    ),
    ...dates.map((date) => ({ ...date, kind: null })),
  ].sort((one, other) => one.start - other.start);

  const labelled: { kind: Kind; date: FoundDate }[] = [];
  const free: FoundDate[] = [];
  const waiting = new Set<Kind>();
  let labels: Kind[] = [];
  let run: FoundDate[] = [];
  let end = 0;

  const close = () => {
    const skipped = Math.max(labels.length - run.length, 0);
    if (run.length > 0) {
      labels.slice(skipped).forEach((kind, index) => labelled.push({ kind, date: run[index]! }));
      labels.slice(0, skipped).forEach((kind) => waiting.add(kind));
      free.push(...run.slice(labels.length - skipped));
    } else {
      labels.forEach((kind) => waiting.add(kind));
    }
    labels = [];
    run = [];
  };

  for (const item of items) {
    if (item.start - end > MAX_GAP || (item.kind && run.length > 0)) close();
    if (item.kind === null) {
      run.push(item);
      // Both ends of a period have one label.
    } else if (labels.at(-1) !== item.kind) {
      labels.push(item.kind);
    }
    end = item.end;
  }
  close();

  return { dates, labelled, free, waiting };
}

/** The dates of an invoice, and which of them is the one it was issued on. */
function findInvoiceDates(plainText: string, invoiceNumber: string) {
  // The number itself as a whole: `11` is not in `05.11.2026`.
  const number =
    `(?<![${LETTERS_LEFT}\\d][-./]?)` +
    plainLetters(invoiceNumber)
      .trim()
      .replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&") +
    `(?![-./]?[${LETTERS_LEFT}\\d])`;
  const afterNumber = new RegExp(`${number}(?:[\\s/,(-]|${words.dated}){1,20}$`, "u");
  // `RUN-10-2026` and `10/2026` are not the month of the work. A bare number could be a day.
  const text = /^\d*$/.test(invoiceNumber.trim())
    ? plainText
    : plainText.replace(new RegExp(number, "gu"), (found) => "#".repeat(found.length));
  const { dates, labelled, free, waiting } = readDates(text);

  // `Invoice no. 5 of 30.11.2026`
  const dated = invoiceNumber.trim()
    ? dates.find((date) =>
        afterNumber.test(
          plainText.slice(Math.max(date.start - invoiceNumber.length - 20, 0), date.start),
        ),
      )
    : undefined;
  const issued =
    labelled.find(({ kind }) => kind === "issue")?.date ??
    labelled.find(({ kind }) => kind === "any")?.date ??
    dated ??
    // The labels stand apart from their dates, and there is a date for each of them.
    ((waiting.has("issue") || waiting.has("any")) &&
    free.filter((date) => !date.isRange).length >=
      [waiting.has("issue") || waiting.has("any"), waiting.has("due")].filter(Boolean).length
      ? free.find((date) => !date.isRange)
      : undefined);

  return { text, dates, labelled, dated, issued };
}

export function checkInvoiceDates(
  plainText: string,
  { invoiceNumber, period }: { invoiceNumber: string; period: { start: string; end: string } },
): { issueDate: InvoiceFactStatus; performanceDate: InvoiceFactStatus } {
  const { text, dates, labelled, issued } = findInvoiceDates(plainText, invoiceNumber);

  const isInPeriod = (day: string) => day >= period.start && day <= period.end;
  const hasPerformanceDate =
    labelled.some(({ kind }) => kind === "performance") ||
    SAME_DAY.test(text) ||
    dates.some((date) => date.isRange && date.days.some(isInPeriod)) ||
    namesMonth(text, period.start) ||
    // Work that was done when the invoice was issued needs no date of its own.
    (issued?.days.every(isInPeriod) ?? false);

  return {
    issueDate: issued ? "found" : "missing",
    performanceDate: hasPerformanceDate ? "found" : "missing",
  };
}

/** Days like `2026-11-05`. Null is a day the invoice does not clearly say. */
export type InvoiceDays = {
  issuedOn: string | null;
  performedOn: string | null;
  /** It is on the invoice, and not only the end of the period. */
  isPerformanceSaid: boolean;
  dueOn: string | null;
  /** Nothing in the text is about when to pay. False too when it says so in a way not understood here. */
  hasNoTerm: boolean;
};

/** Longer than any term of payment here. */
const LONGEST_TERM_DAYS = 120;

/**
 * The days themselves, to be entered somewhere. Stricter than the check above: a date counts only next to
 * its own label, when it can mean one day only and that day makes sense for an invoice of this period.
 *
 * Work without a day of its own was done by the end of the period it is for.
 */
export function readInvoiceDays(
  rawText: string,
  {
    invoiceNumber,
    period,
    uploadedOn,
  }: {
    invoiceNumber: string;
    period: { start: string; end: string };
    /** It was issued by then. */
    uploadedOn: string;
  },
): InvoiceDays {
  // Of a file that could not be read nothing is known, not even that it says no day of the work.
  if (!rawText.trim()) {
    return {
      ...{ issuedOn: null, performedOn: null, isPerformanceSaid: false },
      ...{ dueOn: null, hasNoTerm: false },
    };
  }
  const { text, dates, labelled, dated } = findInvoiceDates(plainLetters(rawText), invoiceNumber);
  const datesOf = (kind: Kind) =>
    labelled.filter((label) => label.kind === kind).map(({ date }) => date);
  const theDay = (found: FoundDate[], from: string, to: string) => {
    const days = found.map((date) => date.days.filter((day) => day >= from && day <= to));
    const [day, ...others] = new Set(days.flat());
    // One that makes no sense says that the label or the date was misread.
    return day && others.length === 0 && days.every((own) => own.length > 0) ? day : null;
  };

  const issueDates = [datesOf("issue"), datesOf("any"), dated ? [dated] : []].find(
    (found) => found.length > 0,
  );
  const issuedOn = theDay(issueDates ?? [], period.start, uploadedOn);
  const latest = addDays(uploadedOn, LONGEST_TERM_DAYS);
  const performed = datesOf("performance").filter((date) => !date.isRange);
  // `Please pay until 30 November`: a later day that nothing here explains may be the one.
  const explained = new Set(
    [...datesOf("issue"), ...datesOf("performance")].map(({ start }) => start),
  );
  const hasLaterDay = dates.some(
    ({ start, isRange, days }) =>
      !isRange && !explained.has(start) && days.some((day) => issuedOn !== null && day > issuedOn),
  );
  const isSameDay = SAME_DAY.test(text);
  return {
    issuedOn,
    performedOn:
      performed.length > 0
        ? theDay(performed, period.start, latest)
        : isSameDay
          ? issuedOn
          : period.end,
    isPerformanceSaid: performed.length > 0 || isSameDay,
    dueOn: theDay(datesOf("due"), issuedOn ?? period.start, latest),
    hasNoTerm:
      datesOf("due").length === 0 && !hasLaterDay && !TERM.test(text.replace(AMOUNT_DUE, "")),
  };
}

/** Says how much, not when. */
const AMOUNT_DUE =
  /\b(?:amount|total|balance)\s+due(?=\s*(?::|\(|$|[€$£\d]|(?:eur|usd|huf|gbp)\b))/gmu;

/** `Net 30`, but not `Net 30.00` or `Net 30 EUR`. */
const TERM = new RegExp(
  `${words.dueDate}|${words.paymentTerms}|\\d[^\\n\\d]{0,20}${words.dayCount}|` +
    `(?:within|innerhalb|innen|binnen)[^\\n]{1,20}${words.dayCount}|` +
    `(?<![${LETTERS_LEFT}])net(?:to)?\\s?\\d{1,3}(?![.,\\s]?\\d|\\s?(?:[€$£]|eur|usd|huf|gbp|ft))`,
  "u",
);

function addDays(day: string, count: number) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** `Leistungsdatum entspricht Rechnungsdatum` */
const SAME_DAY = new RegExp(`${words.performanceDate}[^\\n\\d:]{1,20}${words.issueDate}`, "u");

/** `October 2026`, `2026. október`, `10/2026` or `2026-10`, on their own and not in a date. */
function namesMonth(text: string, periodStart: string) {
  const [year = "", month = ""] = periodStart.split("-");
  const number = `0?${Number(month)}`;
  const written = [
    ...text.matchAll(
      new RegExp(
        `(?<!\\d[ .]{0,2}|[${LETTERS_LEFT}])([${LETTERS_LEFT}]{3,})${OF}${year}(?!\\d)`,
        "gu",
      ),
    ),
    ...text.matchAll(
      new RegExp(`(?<!\\d)${year}${OF}([${LETTERS_LEFT}]{3,})(?![ .]{0,2}\\d)`, "gu"),
    ),
  ];

  return (
    written.some(([, name]) => monthsNamed(name!).includes(Number(month))) ||
    new RegExp(
      `(?<![${LETTERS_LEFT}\\d]|\\d[-./])(?:${number}\\s?[-./]\\s?${year}|${year}\\s?[-./]\\s?${number})(?![-./]?\\d|\\s\\d)`,
      "u",
    ).test(text)
  );
}
