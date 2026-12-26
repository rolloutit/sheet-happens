import { describe, expect, it } from "vitest";

import {
  fullYears,
  noticePlan,
  reasonHints,
  severanceOf,
  statutoryNoticeDays,
  terminationProblem,
  needsGraveConduct,
  needsOtherJob,
  type EmployerNoticeInput,
  type MutualTerminationInput,
} from "./termination";

const notice: EmployerNoticeInput = {
  ...{ kind: "employerNotice", issuedOn: "2027-01-15", leaveDays: "" },
  ...{ noticeFrom: "2027-01-16", noticeDays: 30, release: "half" },
  ...{ situation: "none", reasonCategory: "operation", otherJob: "none" },
  reason: "2027. január 4-én a cég megszüntette a kézi tesztelést.",
};
const agreement: MutualTerminationInput = {
  ...{ kind: "mutualTermination", issuedOn: "2027-01-15", leaveDays: "" },
  ...{ lastDay: "2027-01-31", lastWorkingDay: "2027-01-20" },
};

describe("the years of an employment", () => {
  it("are over on the day before the anniversary", () => {
    expect(fullYears("2024-03-01", "2027-02-27")).toBe(2);
    expect(fullYears("2024-03-01", "2027-02-28")).toBe(3);
    expect(fullYears("2024-02-29", "2027-02-28")).toBe(3);
    expect(fullYears("2027-01-01", "2026-12-31")).toBe(0);
    expect(fullYears("", "2026-12-31")).toBe(0);
  });
});

describe("the notice period", () => {
  // Mt. 69. § (2)
  it.each([
    [2, 30],
    [3, 35],
    [5, 45],
    [8, 50],
    [10, 55],
    [15, 60],
    [18, 70],
    [20, 90],
    [31, 90],
  ])("after %i years is %i days", (years, days) => {
    expect(statutoryNoticeDays(`${2027 - years}-01-15`, "2027-01-15")).toBe(days);
  });

  it("ends in the part without work, rounded up for the employee", () => {
    expect(noticePlan({ ...notice, noticeDays: 35 })).toEqual({
      lastDay: "2027-02-19",
      releaseDays: 18,
      releasedFrom: "2027-02-02",
      lastWorkingDay: "2027-02-01",
    });
  });

  it("has no work in it when all of it is released", () => {
    expect(noticePlan({ ...notice, release: "whole" })).toEqual({
      lastDay: "2027-02-14",
      releaseDays: 30,
      releasedFrom: "2027-01-16",
      lastWorkingDay: "2027-01-15",
    });
  });
});

describe("severance pay", () => {
  const after = (years: number, change: Partial<EmployerNoticeInput> = {}) =>
    severanceOf({ ...notice, ...change }, `${2027 - years}-01-15`);

  // Mt. 77. § (3) and (4)
  it.each([
    [3, 1, 2],
    [5, 2, 3],
    [10, 3, 5],
    [15, 4, 6],
    [20, 5, 8],
    [25, 6, 9],
  ])("after %i years is %i months, and %i near retirement", (years, months, more) => {
    expect(after(years)).toEqual({ months, reason: null });
    expect(after(years, { situation: "nearRetirement" })).toEqual({ months: more, reason: null });
  });

  it("is not due in every case, and says why", () => {
    expect(after(2).reason).toBe("shortService");
    expect(after(9, { reasonCategory: "conduct" }).reason).toBe("conduct");
    expect(after(9, { reasonCategory: "ability" }).reason).toBe("ability");
    expect(after(9, { situation: "pensioner" }).reason).toBe("pensioner");
    // Health is the one kind of ability that keeps it.
    expect(after(9, { reasonCategory: "health" })).toEqual({ months: 2, reason: null });
  });
});

describe("what the law asks more for", () => {
  it("is another job, or conduct as grave as for dismissal at once", () => {
    for (const situation of ["nearRetirement", "parent"] as const) {
      expect(needsOtherJob({ situation, reasonCategory: "operation" })).toBe(true);
      expect(needsOtherJob({ situation, reasonCategory: "health" })).toBe(true);
      expect(needsOtherJob({ situation, reasonCategory: "conduct" })).toBe(false);
      expect(needsGraveConduct({ situation, reasonCategory: "conduct" })).toBe(true);
    }
    expect(needsOtherJob({ situation: "rehabilitation", reasonCategory: "health" })).toBe(true);
    expect(needsOtherJob({ situation: "rehabilitation", reasonCategory: "ability" })).toBe(false);
    expect(needsOtherJob({ situation: "none", reasonCategory: "operation" })).toBe(false);
    expect(needsGraveConduct({ situation: "none", reasonCategory: "conduct" })).toBe(false);
  });
});

describe("what keeps a paper from being made", () => {
  const since = "2024-02-01";
  it.each<[string, Partial<EmployerNoticeInput>, string | null]>([
    ["nothing", {}, null],
    ["a notice that starts at once", { noticeFrom: "2027-01-15" }, "invalid_dates"],
    ["one shorter than a month", { noticeDays: 29 }, "invalid_dates"],
    ["one longer than six months", { noticeDays: 185 }, "invalid_dates"],
    ["a day that does not exist", { noticeFrom: "2027-02-30" }, "invalid_dates"],
    ["no reason", { reason: "Átszervezés." }, "reason_missing"],
    ["no reason for a pensioner", { reason: "", situation: "pensioner" }, null],
    ["a short one for a pensioner", { reason: "Mert.", situation: "pensioner" }, "reason_missing"],
    ["too many paragraphs", { reason: "Egy sor.\n".repeat(31) }, "invalid_field"],
    ["a quarter of a day", { leaveDays: "4.25" }, "invalid_field"],
  ])("a notice: %s", (_name, change, problem) => {
    expect(terminationProblem({ ...notice, ...change }, since)).toBe(problem);
  });

  it.each<[string, Partial<MutualTerminationInput>, string | null]>([
    ["nothing", {}, null],
    ["an end before the signature", { lastDay: "2027-01-14" }, "invalid_dates"],
    ["work after the end", { lastWorkingDay: "2027-02-01" }, "invalid_dates"],
    ["work before the start", { lastWorkingDay: "2024-01-31" }, "invalid_dates"],
  ])("an agreement: %s", (_name, change, problem) => {
    expect(terminationProblem({ ...agreement, ...change }, since)).toBe(problem);
  });

  it("is an employment that has not started", () => {
    expect(terminationProblem(notice, "2027-01-16")).toBe("invalid_dates");
    expect(terminationProblem(notice, "")).toBe("invalid_dates");
  });
});

describe("hints about a reason", () => {
  const hints = (
    reason: string,
    reasonCategory: EmployerNoticeInput["reasonCategory"] = "conduct",
  ) => reasonHints({ reason, reasonCategory });

  it("ask for dates and facts, and say nothing about an empty one", () => {
    expect(hints("  ")).toEqual([]);
    expect(hints("Bizalomvesztés miatt.")).toEqual(["short", "noDate", "vague"]);
    expect(hints("Alkalmatlan a munkakörre.", "health")).toEqual(["short"]);
    expect(hints(`2026. október 5-én nem jött be. ${"Részletes leírás. ".repeat(12)}`)).toEqual([]);
  });
});
