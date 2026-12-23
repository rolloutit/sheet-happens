export type ClientBillingErrorCode =
  | "not_found"
  /** The project is billed by the hour, so an instalment would never be counted. */
  | "hourly_project"
  /** Nobody pays for an internal project, so it cannot have a client rate or a fee. */
  | "internal_project"
  /** The new rate is the one already valid on that day. */
  | "internal_unchanged"
  | "client_unchanged"
  /** A submitted timesheet already holds that work with the old rate. */
  | "submitted_month"
  | "nothing_to_change"
  | "scope_mismatch"
  | "invalid_amount"
  | "invalid_currency"
  | "invalid_date";

/** Carries a code, not a sentence: the action turns it into the admin's language. */
export class ClientBillingError extends Error {
  constructor(readonly code: ClientBillingErrorCode) {
    super(code);
    this.name = "ClientBillingError";
  }
}
