import type { QuickPayslipSplit } from "@/src/server/quick";

export type QuickActionState = { status: "success" | "error"; message: string };

export type QuickPayslipInput = {
  payslipId: string;
  /** What the admin confirmed, like `1234567.00`. */
  grossAmount: string;
};
export type QuickPayslipSplitState =
  { status: "success"; split: QuickPayslipSplit } | { status: "error"; message: string };

/** The admin's answer about an item in QUiCK that may be the invoice. */
export type QuickSuspectInput = { invoiceId: string; expenseId: number; isSame: boolean };
