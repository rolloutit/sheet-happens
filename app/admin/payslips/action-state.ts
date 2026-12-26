import type { PayslipBatchReview } from "@/src/lib/payslip-batch";
import type { PayslipReconcileOutcome } from "@/src/server/leave";
import type { PayslipBatchResult } from "@/src/server/payslips";

export type AdminPayslipActionState = {
  status: "idle" | "success" | "error";
  message: string;
  replaced?: boolean;
  /** What the upload did to the member's leave balance, for the admin to see. */
  leaveReconciliation?: PayslipReconcileOutcome;
};

export const initialAdminPayslipActionState: AdminPayslipActionState = {
  status: "idle",
  message: "",
};

type BatchFailure = { status: "error"; message: string };

export type ReviewPayslipBatchState =
  { status: "success"; review: PayslipBatchReview } | BatchFailure;
export type PayslipBatchPagesState = { status: "success"; pdf: Uint8Array } | BatchFailure;
export type ImportPayslipBatchState =
  { status: "success"; results: PayslipBatchResult[] } | BatchFailure;
