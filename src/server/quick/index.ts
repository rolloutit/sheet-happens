/**
 * Dividing the cost of people over the cost types of QUiCK (docs/quick-integration.md). The
 * pages only read from QUiCK; what writes there is the queue in `sends.ts`, run by the notification
 * dispatcher. An admin can only ask it for one invoice, or approve one payslip for it.
 *
 * Admin only: a preview shows what everybody earns, so call it only behind `requireAdminAppMember` or
 * `requireAdminAppMemberForAction`. `access.test.ts` checks the callers.
 */
export type { QuickPartner } from "./client";
export type { QuickComparison, QuickPreviewLine } from "./compare";
export { syncQuickCostTypes, type CostTypeChoice, type QuickActor } from "./cost-types";
export { decideQuickSuspect } from "./decisions";
export * from "./errors";
export * from "./missing-invoices";
export {
  correctInvoiceNumber,
  suggestInvoiceNumbers,
  type InvoiceNumberCorrection,
  type InvoiceNumberSuggestion,
} from "./number-correction";
export * from "./pairing";
export type { QuickPartnerSuggestion } from "./partner-suggestions";
export * from "./payslip-approval";
export * from "./preview";
export { requestInvoiceSend } from "./sends";
export { getRestTargets, type RestTarget } from "./rest-targets";
