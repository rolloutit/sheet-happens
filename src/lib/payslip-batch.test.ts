import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  changePayslipBatchRow,
  employeesWithoutPayslip,
  isCompleteNewEmployee,
  isPayslipPersonOpen,
  payslipBatchRows,
  toPayslipBatchDecisions,
  viewPayslipBatchRows,
  type PayslipBatchItem,
  type PayslipBatchReview,
} from "./payslip-batch";

const item = (page: number, rest: Partial<PayslipBatchItem> = {}): PayslipBatchItem => ({
  pages: [page],
  printedName: `Person ${page}`,
  month: "2026-11",
  memberId: null,
  reasons: [],
  selected: false,
  newEmployee: null,
  ...rest,
});
const employee = (id: string, active = true) => ({ id, name: id, email: `${id}@x.test`, active });
const review = (
  items: PayslipBatchItem[],
  rest: Partial<PayslipBatchReview> = {},
): PayslipBatchReview => ({ items, month: "2026-11", employees: [], uploaded: [], ...rest });

const newEmployee = {
  firstName: "Elek",
  lastName: "Teszt",
  email: "elek@example.com",
  startDate: "2026-11-01",
  preset: "FULL_40",
} as const;

describe("the review of a payslip batch", () => {
  it("is green, amber or red by who was found and how surely", () => {
    const rows = payslipBatchRows(
      review([
        item(1, { memberId: "a", selected: true }),
        item(2, { memberId: "b", reasons: ["partial_name"] }),
        item(3, { reasons: ["no_match"] }),
      ]),
    );
    expect(viewPayslipBatchRows(rows, []).map(({ status, ready }) => [status, ready])).toEqual([
      ["matched", true],
      ["check", true],
      ["unmatched", false],
    ]);
  });

  it("drops the doubts about the person once the admin has chosen one", () => {
    const [row] = payslipBatchRows(review([item(1, { reasons: ["no_match", "other_month"] })]));
    const chosen = changePayslipBatchRow(row!, { memberId: "a" }, []);
    expect(chosen.selected).toBe(true);
    expect(viewPayslipBatchRows([chosen], [])[0]).toMatchObject({
      status: "check",
      reasons: ["other_month"],
      chosenByHand: true,
    });
  });

  it("does not tick a row whose payslip would replace one that is there", () => {
    const uploaded = [{ memberId: "a", month: "2026-11" }];
    const [row] = payslipBatchRows(review([item(1, { reasons: ["no_match"] })]));
    const chosen = changePayslipBatchRow(row!, { memberId: "a" }, uploaded);
    expect(chosen.selected).toBe(false);

    const ticked = { ...chosen, selected: true };
    const views = viewPayslipBatchRows([ticked], uploaded);
    expect(views[0]).toMatchObject({ replaces: true, reasons: ["already_uploaded"] });
    expect(toPayslipBatchDecisions([ticked], views)).toEqual([
      { pages: [1], month: "2026-11", memberId: "a", replace: true },
    ]);
  });

  it("does not take a chosen month for a confirmed person", () => {
    const [unsure, sure] = payslipBatchRows(
      review([
        item(1, { memberId: "a", month: null, reasons: ["partial_name", "month_missing"] }),
        item(2, { memberId: "b", month: null, reasons: ["month_missing"] }),
      ]),
    );
    expect(changePayslipBatchRow(unsure!, { month: "2026-11" }, []).selected).toBe(false);
    expect(changePayslipBatchRow(sure!, { month: "2026-11" }, []).selected).toBe(true);
  });

  it("holds back two ticked rows of one person and month", () => {
    const rows = payslipBatchRows(
      review([item(1, { memberId: "a", selected: true }), item(2, { reasons: ["no_match"] })]),
    );
    const both = [rows[0]!, changePayslipBatchRow(rows[1]!, { memberId: "a" }, [])];
    const views = viewPayslipBatchRows(both, []);
    expect(views.map(({ ready }) => ready)).toEqual([false, false]);
    expect(views[0]!.reasons).toEqual(["same_person_twice"]);
    expect(toPayslipBatchDecisions(both, views)).toEqual([]);

    const one = [rows[0]!, { ...both[1]!, selected: false }];
    expect(toPayslipBatchDecisions(one, viewPayslipBatchRows(one, []))).toHaveLength(1);
  });

  it("wants every field of a new employee, and keeps the admin's own tick while they type", () => {
    const [row] = payslipBatchRows(review([item(1, { reasons: ["no_match"] })]));
    const started = changePayslipBatchRow(row!, { newEmployee: { ...newEmployee, email: "" } }, []);
    expect(started.selected).toBe(true);
    expect(viewPayslipBatchRows([started], [])[0]!.ready).toBe(false);

    const unticked = { ...started, selected: false };
    const typed = changePayslipBatchRow(unticked, { newEmployee }, []);
    expect(typed.selected).toBe(false);

    const ticked = { ...typed, selected: true };
    const views = viewPayslipBatchRows([ticked], []);
    expect(toPayslipBatchDecisions([ticked], views)).toEqual([
      { pages: [1], month: "2026-11", newEmployee, replace: false },
    ]);
    expect(changePayslipBatchRow(ticked, { newEmployee: null }, []).selected).toBe(false);
  });

  it("holds back a row whose email address the server would refuse", () => {
    const ready = (email: string) => isCompleteNewEmployee({ ...newEmployee, email });
    for (const email of ["elek@example.com", " elek.teszt+1@mail.example.hu "]) {
      expect(ready(email)).toBe(true);
      expect(z.email().safeParse(email.trim()).success).toBe(true);
    }
    for (const email of ["", "elek", "kovács@example.hu", "elek@példa.hu", "a..b@example.com"]) {
      expect(ready(email)).toBe(false);
      expect(z.email().safeParse(email).success).toBe(false);
    }
  });

  it("lists the active employees without a payslip for the month", () => {
    const batch = review([item(1, { memberId: "a" })], {
      employees: [employee("a"), employee("b"), employee("c"), employee("d", false)],
      uploaded: [{ memberId: "b", month: "2026-11" }],
    });
    expect(employeesWithoutPayslip(batch, payslipBatchRows(batch)).map(({ id }) => id)).toEqual([
      "c",
    ]);
  });

  it("offers a choice of person only where it is in doubt", () => {
    expect(isPayslipPersonOpen(item(1, { memberId: "a", reasons: ["inactive"] }))).toBe(false);
    expect(isPayslipPersonOpen(item(1, { memberId: "a", reasons: ["name_changed"] }))).toBe(true);
    expect(isPayslipPersonOpen(item(1, { reasons: ["no_match"] }))).toBe(true);
  });
});
