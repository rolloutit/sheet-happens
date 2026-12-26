export type SalaryErrorCode =
  | "not_found"
  /** A contractor is paid by the hour. */
  | "not_an_employee"
  /** The salary is the one already valid on that day. */
  | "unchanged"
  /** An earlier salary came with the change, but the app already has one. */
  | "previous_known"
  /** The earlier salary has to start before the new one, and be another amount. */
  | "previous_invalid"
  /** Only somebody without a salary was to get one, and there is one now. */
  | "already_known"
  | "nothing_chosen"
  | "invalid_amount"
  | "invalid_currency"
  | "invalid_date";

/** Carries a code, not a sentence: the action turns it into the admin's language. */
export class SalaryError extends Error {
  constructor(readonly code: SalaryErrorCode) {
    super(code);
    this.name = "SalaryError";
  }
}
