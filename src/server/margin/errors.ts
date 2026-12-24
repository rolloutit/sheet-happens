export type MarginErrorCode = "not_found" | "invalid_percent" | "invalid_rate" | "invalid_month";

/** Carries a code, not a sentence: the action turns it into the admin's language. */
export class MarginError extends Error {
  constructor(readonly code: MarginErrorCode) {
    super(code);
    this.name = "MarginError";
  }
}
