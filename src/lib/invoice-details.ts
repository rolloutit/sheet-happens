/** What an invoice has to show about each of its two parties. */
export const INVOICE_DETAIL_FIELDS = ["name", "address", "taxNumber"] as const;
export type InvoiceDetailField = (typeof INVOICE_DETAIL_FIELDS)[number];
export type InvoiceDetails = Record<InvoiceDetailField, string | null>;

/** As long as the same detail of an order (`contractFieldLimit`). */
export const INVOICE_DETAIL_MAX_LENGTH = 300;
