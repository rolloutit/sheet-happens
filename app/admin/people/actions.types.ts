import type { TrackingMode } from "@/src/server/time-tracking";

export type InviteMemberField =
  | "email"
  | "firstName"
  | "lastName"
  | "profile"
  | "role"
  | "defaultCurrencyCode"
  | "timezone"
  | "locale"
  | "schedulePreset"
  | "employmentStart"
  | "allowanceDays"
  | "allowanceNote";

export type UpdateMemberDetailsField =
  | "firstName"
  | "lastName"
  | "displayName"
  | "defaultCurrencyCode"
  | "timezone"
  | "locale"
  | "defaultTrackingMode"
  | "weeklyTargetHours";

export type ScheduleProfileTransitionField = "profile" | "validFrom" | "reason";

export type UpdateMemberDetailsActionInput = {
  memberId: string;
  firstName: string;
  lastName: string;
  displayName: string;
  defaultCurrencyCode: string;
  timezone: string;
  locale: string;
  defaultTrackingMode: TrackingMode;
  /** Decimal hours as typed; empty follows the work schedule. */
  weeklyTargetHours: string;
};

export type ScheduleProfileTransitionActionInput = {
  memberId: string;
  profile: "EMPLOYEE" | "CONTRACTOR";
  validFrom: string;
  reason: string;
};

export type InviteMemberActionState = {
  status: "idle" | "success" | "error";
  message?: string;
  fieldErrors?: Partial<Record<InviteMemberField, string>>;
};

export type UpdateMemberDetailsActionState = {
  status: "success" | "error";
  message: string;
  fieldErrors?: Partial<Record<UpdateMemberDetailsField, string>>;
};

export type ScheduleProfileTransitionActionState = {
  status: "success" | "error";
  message: string;
  fieldErrors?: Partial<Record<ScheduleProfileTransitionField, string>>;
};

export type AdminPeopleActionState = {
  status: "success" | "error";
  message: string;
};

export type ReopenMemberTimeActionInput = {
  memberId: string;
  scope: "week" | "month";
  /** Any day of the week or month to reopen, `YYYY-MM-DD`. */
  day: string;
  reason: string;
};

export type MemberReopeningRow = {
  id: string;
  fromDate: string;
  toDate: string;
  closesAt: string;
  reason: string;
  openedByName: string;
  source: "ADMIN" | "TIMESHEET_REJECTION";
};

export type ListMemberReopeningsActionState =
  | { status: "success"; lockActive: boolean; reopenings: MemberReopeningRow[] }
  | { status: "error"; message: string };
