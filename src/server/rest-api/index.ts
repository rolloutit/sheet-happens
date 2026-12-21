import type { ApiTokenActor } from "@/src/server/api-tokens";
import { parseDateOnly } from "@/src/server/time-tracking";
import {
  getContractorTimesheetStatus,
  parseTimesheetMonthParam,
  type ContractorTimesheetStatus,
} from "@/src/server/timesheets";

import { RestApiError } from "./errors";

export { apiJson, handleApiRequest } from "./handler";
export type { RestHandlerDeps } from "./handler";
export {
  INVOICE_UPLOAD_ERRORS,
  NO_STORE_HEADERS,
  RestApiError,
  restErrorResponse,
  TIMESHEET_SUBMISSION_ERRORS,
  toRestApiError,
  validationError,
} from "./errors";
export type { RestErrorBody, RestErrorCode } from "./errors";

/** `GET /api/v1/hours` bounds; the same as the MCP `time_list_entries` tool. */
export const HOURS_QUERY_LIMITS = {
  rangeDays: 92,
  pageSize: 100,
  pageSizeMax: 200,
  maxMemberIds: 50,
} as const;

export function inclusiveDaySpan(from: string, to: string) {
  return Math.floor((parseDateOnly(to).getTime() - parseDateOnly(from).getTime()) / 86_400_000) + 1;
}

/** `YYYY-MM` from the path, as the first day of that month, or a 400. */
export function parseMonthPathParam(value: string) {
  const periodStart = parseTimesheetMonthParam(value);

  if (!periodStart) {
    throw new RestApiError(400, "VALIDATION", "Month must be YYYY-MM.", {
      details: { fields: { month: ["Use YYYY-MM."] } },
    });
  }

  return periodStart;
}

/** Timesheets and invoices are contractor-only; say so instead of a 404. */
export function requireContractor(actor: ApiTokenActor) {
  if (actor.member.currentProfile !== "CONTRACTOR") {
    throw new RestApiError(
      403,
      "CONTRACTOR_REQUIRED",
      "Timesheets and invoices are contractor-only; this token belongs to an employee.",
    );
  }
}

/**
 * The month's status echoed after a submit or an invoice upload. The write has committed by then,
 * so failing to read it back must not turn a success into a 500 that a script would retry into a
 * 409: the failure is logged, the field is null, and `GET /timesheets/{month}` reads it again.
 */
export async function readTimesheetStatusAfterWrite(
  input: { memberId: string; periodStart: Date },
  logLabel: string,
  deps: { read?: typeof getContractorTimesheetStatus } = {},
): Promise<ContractorTimesheetStatus | null> {
  try {
    return await (deps.read ?? getContractorTimesheetStatus)(input);
  } catch (error) {
    console.error(`${logLabel}: the write succeeded but its status could not be read back`, error);

    return null;
  }
}
