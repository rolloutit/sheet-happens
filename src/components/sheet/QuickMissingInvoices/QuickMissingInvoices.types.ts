import type {
  InvoiceNumberCorrection,
  InvoiceNumberSuggestion,
  QuickMissingInvoice,
  QuickMissingInvoices,
} from "@/src/server/quick";

type Result = { status: "success" | "error"; message: string };

export type QuickMissingInvoicesProps = {
  report: QuickMissingInvoices;
  /** The admin's, for the days the invoices were accepted on. */
  timezone: string;
  /** Where people are paired with a partner. */
  pairingHref: string;
  /** Asks for one invoice to be sent. */
  onSend: (invoiceId: string) => Promise<Result>;
  /** Says whether the item found in QUiCK is this invoice. */
  onDecide: (input: { invoiceId: string; expenseId: number; isSame: boolean }) => Promise<Result>;
  /** What the number of an invoice may be. */
  onSuggestNumbers: (
    invoiceId: string,
  ) => Promise<
    | { status: "success"; suggestions: InvoiceNumberSuggestion[] }
    | { status: "error"; message: string }
  >;
  /** `shared` changes nothing: these months of the person have that number already. */
  onCorrectNumber: (
    input: InvoiceNumberCorrection,
  ) => Promise<Result | { status: "shared"; months: string[] }>;
};

export type InvoiceNumberDialogProps = Pick<
  QuickMissingInvoicesProps,
  "onSuggestNumbers" | "onCorrectNumber"
> & {
  invoice: QuickMissingInvoice;
  onClose: () => void;
  onCorrected: (result: Result) => void;
};
