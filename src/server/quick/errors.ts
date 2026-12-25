export type QuickErrorCode =
  /** What went wrong between here and QUiCK. */
  | "not_configured"
  | "unauthorized"
  | "rate_limited"
  | "unavailable"
  | "invalid_response"
  /** QUiCK understood a write and refused it, so nothing changed there. */
  | "rejected"
  /** A write was made and its answer is not known: it may have arrived. */
  | "unclear"
  /** A cost type to book on was deleted in QUiCK. */
  | "cost_type_gone"
  /** Why a document waits to be sent. Each one needs a person, in the pairing or in QUiCK. */
  | "partner_unpaired"
  | "project_unpaired"
  /** QUiCK has not read the uploaded file yet, or found no amount in it. */
  | "not_read_yet"
  | "amount_differs"
  | "mixed_vat"
  /** The item is under another partner or number, or under none. */
  | "details_differ"
  | "several_items"
  /** Of a payslip: the hours, the pairing or the file changed since an admin looked at the split. */
  | "split_changed"
  /** Of a payslip: a part of the salary has no cost type to go to. */
  | "rest_unpaired"
  | "invalid_amount"
  /** Somebody took the item out of the accounting there. */
  | "excluded"
  /** Checked there already, with another split. */
  | "locked_differs"
  /** A fault on this side, only in the row of a document to be sent. */
  | "unexpected"
  /** What is wrong with a pairing. */
  | "invalid_name"
  | "unknown_cost_type"
  | "unknown_partner"
  | "not_found";

/** Carries a code, not a sentence: the page turns it into the admin's language. */
export class QuickError extends Error {
  constructor(readonly code: QuickErrorCode) {
    super(code);
    this.name = "QuickError";
  }
}
