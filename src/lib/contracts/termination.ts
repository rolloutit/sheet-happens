import { addUtcDays, isDateValue, parseDateValue, toDateValue } from "@/src/lib/date-values";

/**
 * What ends an employment, and what the Labour Code (2012. évi I. törvény, "Mt.") makes of it: how
 * long the notice is, how much of it has no work in it, and how many months of severance pay are due.
 * Checked against the text in force in December 2026.
 */

export const TERMINATION_KINDS = ["mutualTermination", "employerNotice"] as const;
export type TerminationKind = (typeof TERMINATION_KINDS)[number];

export function isTerminationKind(kind: string): kind is TerminationKind {
  return (TERMINATION_KINDS as readonly string[]).includes(kind);
}

/** Mt. 66. § (2). Health is apart from ability, because only the other one costs the severance pay. */
export const REASON_CATEGORIES = ["operation", "conduct", "ability", "health"] as const;
export type ReasonCategory = (typeof REASON_CATEGORIES)[number];

/** Who the law asks more for, Mt. 66. § (4) to (9) and 77. § (4) to (5). */
export const EMPLOYEE_SITUATIONS = [
  "none",
  "nearRetirement",
  "parent",
  "rehabilitation",
  "pensioner",
] as const;
export type EmployeeSituation = (typeof EMPLOYEE_SITUATIONS)[number];

type SharedInput = {
  /** The date on the paper, on which it is also handed over. */
  issuedOn: string;
  /** Untaken leave to be paid out, as typed: "4" or "4,5". Empty: the paper names no number. */
  leaveDays: string;
};

export type MutualTerminationInput = SharedInput & {
  kind: "mutualTermination";
  /** Last day of the employment. */
  lastDay: string;
  lastWorkingDay: string;
};

export type EmployerNoticeInput = SharedInput & {
  kind: "employerNotice";
  noticeFrom: string;
  noticeDays: number;
  /** Released from work for half of the notice, which is the least the law allows, or for all of it. */
  release: "half" | "whole";
  situation: EmployeeSituation;
  reasonCategory: ReasonCategory;
  /** What happened, in the employer's own words. A line is a paragraph. */
  reason: string;
  /** Where the law asks for it: there is no other job to offer, or the employee turned it down. */
  otherJob: "none" | "declined";
};

export type TerminationInput = MutualTerminationInput | EmployerNoticeInput;

export const MIN_NOTICE_DAYS = 30;
/** Mt. 69. § (3): up to six months. */
export const MAX_NOTICE_DAYS = 184;
/** Shorter than this cannot say what happened. */
export const MIN_REASON_LENGTH = 40;
export const MAX_REASON_LENGTH = 6_000;
export const MAX_REASON_LINES = 30;

export const LEAVE_DAYS_PATTERN = /^\d{1,2}(?:[.,]5)?$/;

export function addDays(day: string, amount: number) {
  return toDateValue(addUtcDays(parseDateValue(day)!, amount));
}

/** Whole years from one day to another: a year is over on the day before its anniversary. */
export function fullYears(from: string, to: string) {
  if (!isDateValue(from) || !isDateValue(to) || to < from) return 0;
  // The last day counts, too.
  const end = addDays(to, 1);
  const years = Number(end.slice(0, 4)) - Number(from.slice(0, 4));
  return end.slice(5) >= from.slice(5) ? years : years - 1;
}

const NOTICE_EXTRA = [
  [20, 60],
  [18, 40],
  [15, 30],
  [10, 25],
  [8, 20],
  [5, 15],
  [3, 5],
] as const;

/** Mt. 69. § (1) to (2): thirty days, and more after three years. */
export function statutoryNoticeDays(employedSince: string, communicatedOn: string) {
  const years = fullYears(employedSince, communicatedOn);
  return MIN_NOTICE_DAYS + (NOTICE_EXTRA.find(([least]) => years >= least)?.[1] ?? 0);
}

const SEVERANCE = [
  [25, 6, 3],
  [20, 5, 3],
  [15, 4, 2],
  [10, 3, 2],
  [5, 2, 1],
  [3, 1, 1],
] as const;

export type Severance = {
  months: number;
  /** Why there is none. */
  reason: "pensioner" | "conduct" | "ability" | "shortService" | null;
};

/** Mt. 77. §: months of absence pay, counted on the day the notice is handed over. */
export function severanceOf(
  input: Pick<EmployerNoticeInput, "issuedOn" | "situation" | "reasonCategory">,
  employedSince: string,
): Severance {
  const { situation, reasonCategory } = input;
  if (situation === "pensioner") return { months: 0, reason: "pensioner" };
  if (reasonCategory === "conduct" || reasonCategory === "ability") {
    return { months: 0, reason: reasonCategory };
  }
  const years = fullYears(employedSince, input.issuedOn);
  const step = SEVERANCE.find(([least]) => years >= least);
  if (!step) return { months: 0, reason: "shortService" };
  const [, months, more] = step;
  return { months: months + (situation === "nearRetirement" ? more : 0), reason: null };
}

/** The days of a notice, Mt. 70. § (1): a fraction of a day off counts as a whole one. */
export function noticePlan({
  noticeFrom,
  noticeDays,
  release,
}: Pick<EmployerNoticeInput, "noticeFrom" | "noticeDays" | "release">) {
  const releaseDays = release === "whole" ? noticeDays : Math.ceil(noticeDays / 2);
  const releasedFrom = addDays(noticeFrom, noticeDays - releaseDays);
  return {
    lastDay: addDays(noticeFrom, noticeDays - 1),
    releaseDays,
    releasedFrom,
    lastWorkingDay: addDays(releasedFrom, -1),
  };
}

/**
 * Mt. 66. § (4) to (7): near retirement, or with a child under three, ability and operation are only a
 * reason when there is no other job to offer; on rehabilitation benefit the same goes for health.
 */
export function needsOtherJob({
  situation,
  reasonCategory,
}: Pick<EmployerNoticeInput, "situation" | "reasonCategory">) {
  if (situation === "nearRetirement" || situation === "parent") return reasonCategory !== "conduct";
  return situation === "rehabilitation" && reasonCategory === "health";
}

/** Mt. 66. § (4) and (6): the same people can only be dismissed for conduct as grave as in 78. § (1). */
export function needsGraveConduct({
  situation,
  reasonCategory,
}: Pick<EmployerNoticeInput, "situation" | "reasonCategory">) {
  return (situation === "nearRetirement" || situation === "parent") && reasonCategory === "conduct";
}

export type TerminationProblem = "invalid_dates" | "reason_missing" | "invalid_field";

/** What keeps the paper from being made. The form asks, and the server asks again. */
export function terminationProblem(
  input: TerminationInput,
  employedSince: string,
): TerminationProblem | null {
  if (input.leaveDays && !LEAVE_DAYS_PATTERN.test(input.leaveDays)) return "invalid_field";
  if (input.kind === "mutualTermination") {
    const { issuedOn, lastDay, lastWorkingDay } = input;
    if (![issuedOn, lastDay, lastWorkingDay, employedSince].every(isDateValue)) {
      return "invalid_dates";
    }
    // An agreement cannot end an employment backwards in time.
    return lastDay < issuedOn || lastWorkingDay > lastDay || lastWorkingDay < employedSince
      ? "invalid_dates"
      : null;
  }

  const { issuedOn, noticeFrom, noticeDays, situation, reason } = input;
  if (![issuedOn, noticeFrom, employedSince].every(isDateValue)) return "invalid_dates";
  // Mt. 68. § (1): the day after it was handed over, at the earliest.
  if (noticeFrom <= issuedOn || employedSince > issuedOn) return "invalid_dates";
  if (
    !Number.isInteger(noticeDays) ||
    noticeDays < MIN_NOTICE_DAYS ||
    noticeDays > MAX_NOTICE_DAYS
  ) {
    return "invalid_dates";
  }
  const written = reason.trim();
  // Mt. 66. § (9): a pensioner needs no reason, but may be given one.
  if (situation === "pensioner" && !written) return null;
  if (written.length < MIN_REASON_LENGTH) return "reason_missing";
  return written.length > MAX_REASON_LENGTH || reasonLines(reason).length > MAX_REASON_LINES
    ? "invalid_field"
    : null;
}

export function reasonLines(reason: string) {
  return reason
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export type ReasonHint = "short" | "noDate" | "vague";

/** Phrases that courts find too general when nothing stands beside them. */
const VAGUE =
  /bizalomveszt|átszervez|nem megfelelő|nem felel meg|elégedetlen|létszámleépít|létszámcsökkent|költségcsökkent/i;
const DATE = /\b(?:19|20)\d{2}\b/;

/** What to look at again in a reason. Hints only: nobody but the employer knows if it is true. */
export function reasonHints({
  reason,
  reasonCategory,
}: Pick<EmployerNoticeInput, "reason" | "reasonCategory">): ReasonHint[] {
  const written = reason.trim();
  if (!written) return [];
  return [
    ...(written.length < 200 ? (["short"] as const) : []),
    ...(reasonCategory !== "health" && !DATE.test(written) ? (["noDate"] as const) : []),
    ...(VAGUE.test(written) && written.length < 400 ? (["vague"] as const) : []),
  ];
}
