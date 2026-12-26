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
  /** Of our own upload: QUiCK read no amount, and the VAT or the currency is not sure enough to fill it in. */
  | "details_missing"
  /** The central bank did not give the exchange rate. */
  | "rate_unavailable"
  | "amount_differs"
  | "mixed_vat"
  /** The item is under another partner or number, or under none. */
  | "details_differ"
  | "several_items"
  /** An item that may be this invoice: its file cannot tell, or only the amount is the same. */
  | "maybe_there"
  /** The invoice is there under another number: its file is this one, or has this number on it. */
  | "number_differs"
  /** The number here is a bank account number, or none at all: it has to be corrected first. */
  | "invalid_number"
  /** The files of the items are still being compared, which goes on with the next attempt. */
  | "still_comparing"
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
  constructor(
    readonly code: QuickErrorCode,
    /** The item in QUiCK that an admin has to decide about. */
    readonly suspectExpenseId: number | null = null,
  ) {
    super(code);
    this.name = "QuickError";
  }
}
