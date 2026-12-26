import { describe, expect, it } from "vitest";

import type { TerminationInput } from "@/src/lib/contracts";
import { agreementInput, noticeInput } from "@/src/server/contracts/test-support";
import { initialState, toInput } from "./termination-state";

const TODAY = "2027-01-15";
const SINCE = "2024-02-01";
const reopen = (input: TerminationInput, since = SINCE) => initialState(input, TODAY, since);

describe("a form that is opened again", () => {
  it("lets the last working day follow a corrected last day", () => {
    const same = { ...agreementInput, lastDay: "2027-02-28", lastWorkingDay: "2027-02-28" };
    const state = reopen(same as TerminationInput);
    expect(toInput({ ...state, lastDay: "2027-03-31" }, SINCE)).toMatchObject({
      ...{ lastDay: "2027-03-31", lastWorkingDay: "2027-03-31" },
    });

    const earlier = reopen({ ...same, lastWorkingDay: "2027-02-10" } as TerminationInput);
    expect(toInput({ ...earlier, lastDay: "2027-03-31" }, SINCE)).toMatchObject({
      lastWorkingDay: "2027-02-10",
    });
  });

  it("counts the notice again from what is corrected", () => {
    const { noticeFrom, noticeDays, ...rest } = reopen(noticeInput);
    const blank = { ...rest, noticeFrom: "", noticeDays: "" };
    const computed = toInput(blank, SINCE);
    const state = reopen(computed);
    expect([state.noticeFrom, state.noticeDays]).toEqual(["", ""]);
    // Ten more years on the job, and a later paper.
    expect(toInput({ ...state, issuedOn: "2027-01-20" }, "2014-02-01")).toEqual(
      toInput({ ...blank, issuedOn: "2027-01-20" }, "2014-02-01"),
    );
    expect(toInput(state, "2014-02-01")).not.toEqual(computed);
    expect([typeof noticeFrom, typeof noticeDays]).toEqual(["string", "string"]);
  });

  it("puts back what was typed over the computed, and sends the same again", () => {
    const typed = { ...noticeInput, noticeFrom: "2027-02-01", noticeDays: 60 };
    const state = reopen(typed);
    expect([state.noticeFrom, state.noticeDays]).toEqual(["2027-02-01", "60"]);
    expect(toInput(state, SINCE)).toEqual(typed);
    for (const input of [noticeInput, agreementInput]) {
      expect(toInput(reopen(input), SINCE)).toEqual(input);
    }
  });
});
