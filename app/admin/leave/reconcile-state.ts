import type { MemberReconcileResult } from "@/src/server/payslips";

export type ReconcileLeaveActionState = {
  status: "idle" | "success" | "error";
  message: string;
  results: MemberReconcileResult[];
};

export const initialReconcileLeaveActionState: ReconcileLeaveActionState = {
  status: "idle",
  message: "",
  results: [],
};
