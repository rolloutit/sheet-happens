export type ContractErrorCode =
  | "not_found"
  /** Only contractors get orders. */
  | "not_a_contractor"
  /** Only employees get amendments. */
  | "not_an_employee"
  /** No pay starts on that day for that project any more. */
  | "no_pay"
  /** No salary change starts on that day, or the app does not know what it replaces. */
  | "no_salary_change"
  /** Someone else saved the document since it was opened. */
  | "conflict"
  /** Its text is final; a change needs a new version. */
  | "not_a_draft"
  | "wrong_status"
  | "gaps_left"
  /** A linked amount or date was taken out of the text. */
  | "value_missing"
  | "invalid_content"
  | "invalid_field"
  /** The check digit of a TAJ number or a tax identifier does not match. */
  | "invalid_identifier"
  | "invalid_date"
  /** Another paper that ends the same employment is still being written. */
  | "draft_open"
  /** The days of a termination contradict each other or the law. */
  | "invalid_dates"
  /** An employer's notice has to say why. */
  | "reason_missing"
  /** Nobody has said that no ban on dismissal applies. */
  | "law_not_confirmed"
  | "file_type"
  | "file_size"
  | "not_confirmed"
  | "render_failed";

/** Carries a code, not a sentence: the action turns it into the admin's language. */
export class ContractError extends Error {
  constructor(
    readonly code: ContractErrorCode,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "ContractError";
  }
}
