export type LeaveFormField =
  "memberId" | "type" | "startDate" | "endDate" | "dayPart" | "note" | "file";

export type LeaveActionState = {
  status: "idle" | "success" | "error";
  message: string;
  fieldErrors?: Partial<Record<LeaveFormField, string>>;
  /** Saved, but the allowance could not be checked: shown as warning toasts. */
  warnings?: string[];
  /**
   * An admin's leave goes over the allowance: `message` asks to confirm, and `overage` is sent back
   * as `confirmedOverage` with the same form to record it anyway.
   */
  confirm?: { message: string; overage: string };
};

export const initialLeaveActionState: LeaveActionState = {
  status: "idle",
  message: "",
};
