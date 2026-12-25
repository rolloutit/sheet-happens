import type { QuickPayslipSplit } from "@/src/server/quick";

export type QuickActionState = { status: "success" | "error"; message: string };

export type QuickPayslipInput = {
  payslipId: string;
  /** What the admin confirmed, like `1234567.00`. */
  grossAmount: string;
};
export type QuickPayslipSplitState =
  { status: "success"; split: QuickPayslipSplit } | { status: "error"; message: string };
