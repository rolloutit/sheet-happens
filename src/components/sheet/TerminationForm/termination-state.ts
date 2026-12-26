import {
  addDays,
  contractField,
  LEAVE_DAYS_PATTERN,
  MAX_NOTICE_DAYS,
  MAX_REASON_LINES,
  MIN_NOTICE_DAYS,
  MIN_REASON_LENGTH,
  needsOtherJob,
  reasonLines,
  statutoryNoticeDays,
  type ContractFieldKey,
  type EmployeeSituation,
  type ReasonCategory,
  type TerminationInput,
  type TerminationKind,
} from "@/src/lib/contracts";
import { isDateValue } from "@/src/lib/date-values";
import type { ContractDetailsInput } from "@/src/server/contracts";

/** What stands in the form. An empty day or number means: the one that follows from the others. */
export type TerminationState = {
  kind: TerminationKind;
  issuedOn: string;
  lastDay: string;
  lastWorkingDay: string;
  noticeFrom: string;
  noticeDays: string;
  release: "half" | "whole";
  leaveDays: string;
  situation: EmployeeSituation;
  reasonCategory: ReasonCategory | "";
  reason: string;
  otherJob: "none" | "declined" | "";
  lawConfirmed: boolean;
};

export type TerminationField =
  Exclude<keyof TerminationState, "kind" | "release" | "situation"> | ContractFieldKey;

export type ProblemCode =
  | "required"
  | "beforeIssued"
  | "afterLastDay"
  | "beforeStart"
  | "afterIssued"
  | "noticeFrom"
  | "noticeDays"
  | "leaveDays"
  | "reason"
  | "reasonLines"
  | "lawConfirm";

/**
 * The form as it was sent. What followed from the other fields then is left empty, so it goes on
 * following them; only what was typed over them is put back.
 */
export function initialState(
  initial: Partial<TerminationInput> | undefined,
  today: string,
  employedSince: string,
): TerminationState {
  const blank: TerminationState = {
    ...{ kind: "mutualTermination", issuedOn: today, leaveDays: "" },
    ...{ lastDay: "", lastWorkingDay: "", noticeFrom: "", noticeDays: "", release: "half" },
    ...{ situation: "none", reasonCategory: "", reason: "", otherJob: "", lawConfirmed: false },
  };
  if (!initial) return blank;
  const { kind, issuedOn, leaveDays } = initial;
  const shared = {
    ...blank,
    ...(kind ? { kind } : {}),
    ...(issuedOn ? { issuedOn } : {}),
    ...(leaveDays ? { leaveDays } : {}),
  };
  if (initial.kind === "mutualTermination") {
    const { lastDay = "", lastWorkingDay = "" } = initial;
    return { ...shared, lastDay, lastWorkingDay: lastWorkingDay === lastDay ? "" : lastWorkingDay };
  }
  if (initial.kind !== "employerNotice") return shared;
  const { noticeFrom, noticeDays, release, situation, reasonCategory, reason, otherJob } = initial;
  const followed = toInput(shared, employedSince);
  const computed = followed.kind === "employerNotice" ? followed : null;
  return {
    ...shared,
    noticeFrom: noticeFrom === computed?.noticeFrom ? "" : (noticeFrom ?? ""),
    noticeDays: noticeDays === computed?.noticeDays ? "" : String(noticeDays ?? ""),
    release: release ?? "half",
    situation: situation ?? "none",
    reasonCategory: reasonCategory ?? "",
    reason: reason ?? "",
    otherJob: otherJob ?? "",
  };
}

/** The form with every empty day and number replaced by the one that follows from the others. */
export function toInput(state: TerminationState, employedSince: string): TerminationInput {
  const { issuedOn } = state;
  const shared = { issuedOn, leaveDays: state.leaveDays.trim() };
  if (state.kind === "mutualTermination") {
    const { kind, lastDay } = state;
    return { kind, ...shared, lastDay, lastWorkingDay: state.lastWorkingDay || lastDay };
  }
  return {
    kind: "employerNotice",
    ...shared,
    noticeFrom: state.noticeFrom || (isDateValue(issuedOn) ? addDays(issuedOn, 1) : ""),
    noticeDays: state.noticeDays
      ? Number(state.noticeDays)
      : statutoryNoticeDays(employedSince, issuedOn),
    release: state.release,
    situation: state.situation,
    // Only a pensioner's notice can do without one, and then nothing in it depends on this.
    reasonCategory: state.reasonCategory || "operation",
    reason: state.reason.trim(),
    otherJob: state.otherJob || "none",
  };
}

/** The first thing that is wrong with each field, in the order the form shows them. */
export function problemsOf(
  state: TerminationState,
  fields: ContractDetailsInput,
): Map<TerminationField, ProblemCode> {
  const employedSince = fields["employee.employmentStart"] ?? "";
  const input = toInput(state, employedSince);
  const problems = new Map<TerminationField, ProblemCode>();
  const add = (field: TerminationField, code: ProblemCode | false) => {
    if (code && !problems.has(field)) problems.set(field, code);
  };

  add("employee.employmentStart", !employedSince && "required");
  add("issuedOn", !input.issuedOn && "required");
  if (input.kind === "mutualTermination") {
    const { issuedOn, lastDay, lastWorkingDay } = input;
    add("lastDay", !lastDay && "required");
    add("lastDay", lastDay < issuedOn && "beforeIssued");
    add("lastWorkingDay", Boolean(lastDay) && lastWorkingDay > lastDay && "afterLastDay");
    add("lastWorkingDay", Boolean(lastDay) && lastWorkingDay < employedSince && "beforeStart");
  } else {
    const { issuedOn, noticeFrom, noticeDays } = input;
    add("employee.employmentStart", employedSince > issuedOn && "afterIssued");
    add("noticeFrom", noticeFrom <= issuedOn && "noticeFrom");
    const inRange = noticeDays >= MIN_NOTICE_DAYS && noticeDays <= MAX_NOTICE_DAYS;
    add("noticeDays", !(Number.isInteger(noticeDays) && inRange) && "noticeDays");
  }
  add(
    "leaveDays",
    input.leaveDays !== "" && !LEAVE_DAYS_PATTERN.test(input.leaveDays) && "leaveDays",
  );
  if (input.kind === "employerNotice") {
    const optional = input.situation === "pensioner" && !input.reason;
    add("reasonCategory", !optional && !state.reasonCategory && "required");
    add(
      "otherJob",
      Boolean(state.reasonCategory) && needsOtherJob(input) && !state.otherJob && "required",
    );
    add("reason", !optional && input.reason.length < MIN_REASON_LENGTH && "reason");
    add("reason", reasonLines(input.reason).length > MAX_REASON_LINES && "reasonLines");
    add("lawConfirmed", !state.lawConfirmed && "lawConfirm");
  }
  return problems;
}

/** Whether a detail a document cannot do without is still blank. */
export function isMissing(key: ContractFieldKey, fields: ContractDetailsInput) {
  return contractField(key).required && !fields[key]?.trim();
}
