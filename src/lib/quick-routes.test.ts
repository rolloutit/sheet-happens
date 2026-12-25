import { expect, it } from "vitest";

import {
  lastFinishedMonth,
  parseQuickMonth,
  QUICK_PAYSLIPS_PATH,
  quickMonthHref,
} from "./quick-routes";

it("opens on the last month that is over", () => {
  expect(lastFinishedMonth("2027-01-01")).toBe("2026-12");
  expect(lastFinishedMonth("2026-10-31")).toBe("2026-09");
});

it("stays on the page when the month changes", () => {
  expect(quickMonthHref(QUICK_PAYSLIPS_PATH, "2026-08")).toBe(
    "/admin/reports/quick/payslips?month=2026-08",
  );
});

it("takes a finished month from the address, and nothing else", () => {
  const parse = (value?: string | string[]) => parseQuickMonth(value, "2026-12-24");
  expect(parse("2026-08")).toBe("2026-08");
  for (const value of [undefined, "", "2026-12", "2027-03", "2026-13", "x", ["2026-08"]]) {
    expect(parse(value)).toBe("2026-11");
  }
});
