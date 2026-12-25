import { prisma } from "@/src/server/db/client";
import { invoiceNumberKey } from "@/src/server/invoices/invoice-number";

import { isQuickConfigured, type QuickDeps } from "./client";
import { auditQuick, type QuickActor } from "./cost-types";
import { QuickError } from "./errors";

/**
 * An admin says whether an item in QUiCK is the invoice that waits to be sent. Nothing is written there
 * by this: the invoice is due again, and the next tick goes on with the answer.
 */
export async function decideQuickSuspect(
  input: { invoiceId: string; expenseId: number; isSame: boolean },
  actor: QuickActor,
  deps: QuickDeps & { now?: Date } = {},
) {
  if (!isQuickConfigured(deps.env)) throw new QuickError("not_configured");
  const { invoiceId, expenseId, isSame } = input;
  const now = deps.now ?? new Date();

  await prisma.$transaction(async (tx) => {
    const invoice = await tx.contractorInvoice.findFirst({
      where: { id: invoiceId, status: "ACCEPTED", role: { not: "CANCELLATION" } },
      select: { invoiceNumber: true, timesheet: { select: { contractorMemberId: true } } },
    });
    if (!invoice) throw new QuickError("not_found");
    const memberId = invoice.timesheet.contractorMemberId;
    const documentKey = invoiceNumberKey(invoice.invoiceNumber);

    if (isSame) {
      // One item is one invoice: the split of a second one would overwrite that of the first.
      const taken = await tx.quickSend.count({
        where: { expenseId, NOT: { kind: "INVOICE", memberId, documentKey } },
      });
      if (taken > 0) throw new QuickError("not_found");
      // Whoever else waited for an answer about it goes on without it.
      await tx.quickSend.updateMany({
        where: { suspectExpenseId: expenseId, NOT: { kind: "INVOICE", memberId, documentKey } },
        data: {
          ...{ status: "PENDING", attemptCount: 0, lastError: null, suspectExpenseId: null },
          ...{ requestedAt: now, nextAttemptAt: now },
        },
      });
    }
    const { count } = await tx.quickSend.updateMany({
      // Only about the item that was on the page: another one may have turned up since.
      where: { kind: "INVOICE", memberId, documentKey, suspectExpenseId: expenseId },
      data: {
        ...{ status: "PENDING", attemptCount: 0, lastError: null, suspectExpenseId: null },
        ...{ requestedAt: now, nextAttemptAt: now },
        ...(isSame
          ? { expenseId, confirmedExpenseId: expenseId }
          : { otherExpenseIds: { push: expenseId } }),
      },
    });
    if (count === 0) throw new QuickError("not_found");
    const key = { kind_memberId_documentKey: { kind: "INVOICE" as const, memberId, documentKey } };
    const send = await tx.quickSend.findUniqueOrThrow({ where: key });
    if (!isSame && send.expenseId === expenseId) {
      // It was taken for this invoice until now.
      await tx.quickSend.update({
        where: { id: send.id },
        data: { expenseId: null, confirmedExpenseId: null, isOwnUpload: false },
      });
    }
    await auditQuick(tx, actor, {
      action: isSame ? "quick_send.item_confirmed" : "quick_send.item_ruled_out",
      ...{ targetType: "contractor_invoice", targetId: invoiceId },
      after: { kind: "INVOICE", memberId, expenseId },
    });
  });
}

/** The items an admin said are an invoice, by `confirmedKey`: they are there under another number. */
export async function confirmedItems(memberIds: readonly string[]): Promise<Map<string, number>> {
  const sends = await prisma.quickSend.findMany({
    where: {
      ...{ kind: "INVOICE", memberId: { in: [...memberIds] } },
      confirmedExpenseId: { not: null },
    },
    select: { memberId: true, documentKey: true, confirmedExpenseId: true },
  });
  return new Map(
    sends.map((send) => [`${send.memberId}:${send.documentKey}`, send.confirmedExpenseId!]),
  );
}
export const confirmedKey = (memberId: string, invoiceNumber: string) =>
  `${memberId}:${invoiceNumberKey(invoiceNumber)}`;
