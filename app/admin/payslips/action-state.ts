import type { PayslipReconcileOutcome } from "@/src/server/leave";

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
