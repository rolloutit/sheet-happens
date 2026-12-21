import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import hu from "@/messages/hu.json";
import type { PayslipReconcileOutcome, PayslipReconcileSkipReason } from "@/src/server/leave";
import { usePayslipReconcileText } from "./use-payslip-reconcile-text";

const reasons: PayslipReconcileSkipReason[] = [
  "unreadable",
  "leave_block_missing",
  "invalid_number",
  "inconsistent_numbers",
  "period_missing",
  "name_missing",
  "name_mismatch",
  "month_mismatch",
  "older_than_applied",
  "not_employee",
  "no_payslip",
  "failed",
];

function describeIn(locale: "hu" | "en", outcome: PayslipReconcileOutcome) {
  const messages = locale === "hu" ? hu : en;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <NextIntlClientProvider locale={locale} messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
  return renderHook(() => usePayslipReconcileText(), { wrapper }).result.current.describe(outcome);
}

describe("usePayslipReconcileText", () => {
  it.each(["hu", "en"] as const)(
    "has a reason for every way a payslip can be skipped (%s)",
    (locale) => {
      for (const reason of reasons) {
        const { kind, text } = describeIn(locale, { status: "skipped", reason });
        expect(kind).toBe("skipped");
        // A missing message would render as its key path.
        expect(text).not.toContain("payslipReconcile");
        expect(text).not.toContain("reasons.");
      }
    },
  );

  it("lists what changed, with the numbers, in Hungarian", () => {
    const { kind, text } = describeIn("hu", {
      status: "updated",
      year: 2026,
      asOfMonth: "2026-11",
      allowance: "changed",
      before: { allowanceHalfDays: 50, usedHalfDays: 20, availableHalfDays: 30 },
      after: { allowanceHalfDays: 66, usedHalfDays: 23, availableHalfDays: 43 },
    });

    expect(kind).toBe("updated");
    expect(text).toContain("2026. november");
    expect(text).toContain("Keret: 25 nap → 33 nap");
    expect(text).toContain("Kivett: 10 nap → 11,5 nap");
    expect(text).toContain("Maradék: 15 nap → 21,5 nap");
  });

  it("names an allowance that was set from nothing, in English", () => {
    const { text } = describeIn("en", {
      status: "updated",
      year: 2026,
      asOfMonth: "2026-11",
      allowance: "set",
      before: { allowanceHalfDays: null, usedHalfDays: 0, availableHalfDays: null },
      after: { allowanceHalfDays: 66, usedHalfDays: 22, availableHalfDays: 44 },
    });

    expect(text).toContain("Allowance set: 33 days");
    expect(text).toContain("Taken: 0 days → 11 days");
    expect(text).not.toContain("Allowance:");
  });

  it("says a matching balance matches", () => {
    const { kind, text } = describeIn("en", {
      status: "matched",
      year: 2026,
      asOfMonth: "2026-11",
      numbers: { allowanceHalfDays: 66, usedHalfDays: 22, availableHalfDays: 44 },
    });

    expect(kind).toBe("matched");
    expect(text).toContain("matches the payslip");
    expect(text).toContain("33 days");
  });
});
