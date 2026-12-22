import {
  ReportLinePersistenceError,
  type ReportLinePersistenceErrorCode,
} from "@/src/server/reports/report-line-persistence";
import {
  DeclarationError,
  type DeclarationErrorCode,
} from "@/src/server/time-tracking/declarations";
import { TimesheetReviewError } from "@/src/server/timesheets/admin-review";
import {
  TimeTrackingDateError,
  TimeTrackingError,
  type TimeTrackingDateErrorCode,
  type TimeTrackingErrorCode,
} from "@/src/server/time-tracking";

/**
 * The closed set of failures a tool can report back to a model.
 *
 * These are read by an agent, not a person, so they are English and stable — the model narrates the
 * outcome to the user in the user's own language. Renaming one is a breaking wire change; adding one
 * is not.
 *
 * Deliberately coarser than `TimeTrackingErrorCode`: the domain distinguishes "not active for this
 * date" from "not assigned for this week" because its two callers look up assignments differently,
 * while an agent's only useful move is the same either way — re-read the context and pick another
 * project.
 */
export type McpErrorCode =
  | "VALIDATION"
  | "MEMBER_NOT_FOUND"
  | "PROJECT_REQUIRED"
  | "PROJECT_NOT_AVAILABLE"
  | "PROJECT_DECLARES_MONTHLY"
  | "INVALID_DATE"
  | "INVALID_TIME"
  | "END_BEFORE_START"
  | "START_END_REQUIRED"
  | "DURATION_INVALID"
  | "DAILY_LIMIT_EXCEEDED"
  | "DESCRIPTION_REQUIRED"
  | "DESCRIPTION_TOO_LONG"
  | "ENTRY_NOT_FOUND"
  | "ENTRY_LOCKED"
  | "ENTRY_IS_DECLARED"
  | "PERIOD_LOCKED"
  | "DAY_ON_LEAVE"
  | "DATE_IN_FUTURE"
  | "DATE_CLOSED"
  | "TIMER_ALREADY_RUNNING"
  | "NO_TIMER_RUNNING"
  | "TIMER_DISCARDED_DAILY_LIMIT"
  | "RANGE_TOO_LARGE"
  | "CURSOR_INVALID"
  /** Admin tools: no timesheet, invoice or declaration with that id. */
  | "NOT_FOUND"
  /** Admin tools: it exists, but its current state does not allow that decision. */
  | "INVALID_STATE"
  | "REASON_REQUIRED"
  | "INTERNAL";

export type McpErrorDetails = Record<string, unknown>;

export type McpMappedError = {
  code: McpErrorCode;
  message: string;
  details?: McpErrorDetails;
};

/**
 * The primary map: domain code → wire code.
 *
 * Keying on the code rather than the English sentence is the point of
 * `TimeTrackingError.code` — a reworded message no longer silently changes what an agent sees.
 * `satisfies` makes adding a domain code a compile error here rather than an `INTERNAL` at runtime.
 */
const DOMAIN_CODE_TO_MCP = {
  MEMBER_NOT_FOUND: "MEMBER_NOT_FOUND",
  ENTRY_NOT_FOUND: "ENTRY_NOT_FOUND",
  ENTRY_LOCKED: "ENTRY_LOCKED",
  ENTRY_IS_DECLARED: "ENTRY_IS_DECLARED",
  PERIOD_LOCKED: "PERIOD_LOCKED",
  // Only reachable through the inactive-week tools, which v1 does not expose. Mapped rather than
  // omitted so a later toolset cannot accidentally surface it as INTERNAL.
  WEEK_LOCKED: "PERIOD_LOCKED",
  DAY_ON_LEAVE: "DAY_ON_LEAVE",
  DATE_IN_FUTURE: "DATE_IN_FUTURE",
  DATE_CLOSED: "DATE_CLOSED",
  PROJECT_REQUIRED: "PROJECT_REQUIRED",
  PROJECT_NOT_AVAILABLE: "PROJECT_NOT_AVAILABLE",
  PROJECT_NOT_ASSIGNED_FOR_WEEK: "PROJECT_NOT_AVAILABLE",
  PROJECT_DECLARES_MONTHLY: "PROJECT_DECLARES_MONTHLY",
  DURATION_INVALID: "DURATION_INVALID",
  DAILY_LIMIT_EXCEEDED: "DAILY_LIMIT_EXCEEDED",
  START_END_REQUIRED: "START_END_REQUIRED",
  END_BEFORE_START: "END_BEFORE_START",
  INVALID_DATE: "INVALID_DATE",
  INVALID_TIME: "INVALID_TIME",
  DESCRIPTION_REQUIRED: "DESCRIPTION_REQUIRED",
  DESCRIPTION_TOO_LONG: "DESCRIPTION_TOO_LONG",
  TIMER_ALREADY_RUNNING: "TIMER_ALREADY_RUNNING",
  NO_TIMER_RUNNING: "NO_TIMER_RUNNING",
  INACTIVE_WEEK_HAS_ENTRIES: "VALIDATION",
  DRAFT_KEY_INVALID: "VALIDATION",
  INVALID_CURSOR: "CURSOR_INVALID",
  // A timezone the runtime cannot format is our bug, not something the model can act on.
  TIMEZONE_FORMAT: "INTERNAL",
} satisfies Record<TimeTrackingErrorCode | TimeTrackingDateErrorCode, McpErrorCode>;

/**
 * The fallback map: exact domain sentence → wire code.
 *
 * Redundant with `DOMAIN_CODE_TO_MCP` today and deliberately kept anyway. It covers the errors that
 * reach us as a plain `Error` — the copy/duplicate helpers re-wrap, and neighbouring domains
 * (`declarations.ts`) throw their own classes — and `errors.test.ts` asserts every sentence in it
 * still exists in `src/server/time-tracking`, so a rename fails loudly in CI instead of degrading a
 * tool result to `INTERNAL` in production.
 */
export const DOMAIN_MESSAGE_TO_MCP: Record<string, McpErrorCode> = {
  "Member not found.": "MEMBER_NOT_FOUND",
  "Time entry not found.": "ENTRY_NOT_FOUND",
  "This entry is locked by a submitted timesheet.": "ENTRY_LOCKED",
  "Declared hours are corrected on the month level.": "ENTRY_IS_DECLARED",
  "This period is locked by a submitted timesheet.": "PERIOD_LOCKED",
  "This week touches a locked period.": "PERIOD_LOCKED",
  "This day is covered by leave.": "DAY_ON_LEAVE",
  "Time cannot be logged on a future date.": "DATE_IN_FUTURE",
  "This week is closed for time logging. Ask an admin to reopen it.": "DATE_CLOSED",
  "Choose a project.": "PROJECT_REQUIRED",
  "This project is not active for the selected date.": "PROJECT_NOT_AVAILABLE",
  "This project is not assigned for the selected week.": "PROJECT_NOT_AVAILABLE",
  "This project declares its hours monthly.": "PROJECT_DECLARES_MONTHLY",
  "Duration must be greater than zero.": "DURATION_INVALID",
  "Daily total cannot exceed 24 hours.": "DAILY_LIMIT_EXCEEDED",
  "Start and end time are required.": "START_END_REQUIRED",
  "Timer end time must be after start time.": "END_BEFORE_START",
  "End time must be after start time.": "END_BEFORE_START",
  "Choose a valid date.": "INVALID_DATE",
  "Choose a valid time.": "INVALID_TIME",
  "Choose a valid start time.": "INVALID_TIME",
  "Choose a valid end time.": "INVALID_TIME",
  "Description is required.": "DESCRIPTION_REQUIRED",
  "Description must be 1000 characters or less.": "DESCRIPTION_TOO_LONG",
  "Stop the running timer before starting another one.": "TIMER_ALREADY_RUNNING",
  "No timer is running.": "NO_TIMER_RUNNING",
  "Could not format date in timezone.": "INTERNAL",
};

/**
 * Model-facing replacements for the codes whose domain sentence assumes a person looking at a grid.
 * Everything absent here keeps the domain's own wording, which is already a plain statement of the
 * rule.
 */
const MESSAGE_OVERRIDES: Partial<Record<McpErrorCode, string>> = {
  PROJECT_NOT_AVAILABLE:
    "That project is not available to log time against on that date. Call time_get_context for the projects you can use.",
  PROJECT_DECLARES_MONTHLY:
    "That project declares its hours a month at a time, so individual entries cannot be written for it.",
  PERIOD_LOCKED: "That period is locked by a submitted timesheet and can no longer be changed.",
  ENTRY_LOCKED: "That entry is locked by a submitted timesheet and can no longer be changed.",
  DAY_ON_LEAVE:
    "The member is on full-day leave that day, so no time can be logged on it. A half-day leave does not block the day.",
  DATE_IN_FUTURE:
    "That date is after today in the member's timezone, and time can only be logged for today or earlier. Call time_get_context for today's date.",
  DATE_CLOSED:
    "That date is in a closed week. Weeks close at Monday 24:00 Budapest time, and only an admin can reopen one, for 24 hours. Call time_get_context for the last closed date and any live reopenings.",
  ENTRY_IS_DECLARED:
    "That entry belongs to a declared month, which is corrected on the month level rather than per entry.",
  CURSOR_INVALID:
    "That page cursor is not usable. Ask again without a cursor to start from the first page.",
  INTERNAL: "Sheet Happens could not complete the request.",
};

export function messageForCode(code: McpErrorCode, domainMessage?: string) {
  return (
    MESSAGE_OVERRIDES[code] ?? domainMessage ?? "Sheet Happens could not complete the request."
  );
}

const REPORT_LINE_CODE_TO_MCP = {
  EMPTY_REASON: "REASON_REQUIRED",
  ENTRY_NOT_FOUND: "ENTRY_NOT_FOUND",
  ENTRY_LOCKED: "ENTRY_LOCKED",
  INVALID_DESCRIPTION: "VALIDATION",
  INVALID_DURATION: "DURATION_INVALID",
  DAILY_LIMIT_EXCEEDED: "DAILY_LIMIT_EXCEEDED",
} satisfies Record<ReportLinePersistenceErrorCode, McpErrorCode>;

const DECLARATION_CODE_TO_MCP = {
  INVALID_PERIOD: "INVALID_DATE",
  INVALID_MINUTES: "DURATION_INVALID",
  NOTE_REQUIRED: "DESCRIPTION_REQUIRED",
  PERIOD_LOCKED: "PERIOD_LOCKED",
  ASSIGNMENT_NOT_FOUND: "PROJECT_NOT_AVAILABLE",
  NOT_DECLARED: "INVALID_STATE",
  TRACKED_ENTRIES_EXIST: "INVALID_STATE",
  DECLARATION_NOT_FOUND: "NOT_FOUND",
  REASON_REQUIRED: "REASON_REQUIRED",
  PROOF_REQUIRED: "INVALID_STATE",
  PROOF_TOO_LARGE: "VALIDATION",
  PROOF_NOT_PDF: "VALIDATION",
} satisfies Record<DeclarationErrorCode, McpErrorCode>;

/**
 * The refusals only the admin toolset can meet. Each class throws fixed sentences with no data in
 * them, so passing the wording on is safe — unlike a stray `Error`, which stays `INTERNAL`.
 */
function mapAdminDomainError(error: unknown): McpMappedError | null {
  if (error instanceof ReportLinePersistenceError) {
    const code = REPORT_LINE_CODE_TO_MCP[error.code];
    return { code, message: messageForCode(code, error.message) };
  }

  if (error instanceof DeclarationError) {
    return { code: DECLARATION_CODE_TO_MCP[error.code], message: error.message };
  }

  if (error instanceof TimesheetReviewError) {
    // Thrown without a code; "… not found." is the one family an agent should treat differently.
    const code = error.message.endsWith("not found.") ? "NOT_FOUND" : "INVALID_STATE";
    return { code, message: error.message };
  }

  return null;
}

/**
 * Turns anything thrown by the domain layer into the tool-result error contract.
 *
 * An unmapped throw becomes `INTERNAL` with a generic message and a correlation id — never the raw
 * message, which could carry a stack, a SQL fragment or another member's data. The caller is
 * expected to log `correlationId` alongside the real error.
 */
export function mapDomainError(
  error: unknown,
  details?: McpErrorDetails,
): McpMappedError & { correlationId?: string } {
  if (error instanceof TimeTrackingError || error instanceof TimeTrackingDateError) {
    const code = DOMAIN_CODE_TO_MCP[error.code];

    return {
      code,
      message: messageForCode(code, error.message),
      ...(details ? { details } : {}),
    };
  }

  const adminError = mapAdminDomainError(error);

  if (adminError) {
    return { ...adminError, ...(details ? { details } : {}) };
  }

  if (error instanceof Error) {
    const mapped = DOMAIN_MESSAGE_TO_MCP[error.message];

    if (mapped) {
      return {
        code: mapped,
        message: messageForCode(mapped, error.message),
        ...(details ? { details } : {}),
      };
    }
  }

  return {
    code: "INTERNAL",
    message: messageForCode("INTERNAL"),
    correlationId: crypto.randomUUID(),
    ...(details ? { details } : {}),
  };
}
