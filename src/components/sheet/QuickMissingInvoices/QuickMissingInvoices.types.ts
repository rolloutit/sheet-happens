import type { QuickMissingInvoices } from "@/src/server/quick";

export type QuickMissingInvoicesProps = {
  report: QuickMissingInvoices;
  /** The admin's, for the days the invoices were accepted on. */
  timezone: string;
  /** Where people are paired with a partner. */
  pairingHref: string;
  /** Asks for one invoice to be sent. */
  onSend: (invoiceId: string) => Promise<{ status: "success" | "error"; message: string }>;
  /** Says whether the item found in QUiCK is this invoice. */
  onDecide: (input: {
    invoiceId: string;
    expenseId: number;
    isSame: boolean;
  }) => Promise<{ status: "success" | "error"; message: string }>;
};
