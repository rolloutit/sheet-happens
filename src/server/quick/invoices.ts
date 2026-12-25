import { splitTimesheet } from "@/src/server/cost-split";
import { prisma } from "@/src/server/db/client";
import { invoiceNumberKey } from "@/src/server/invoices/invoice-number";
import { getObjectStorage } from "@/src/server/storage";

import { fetchQuickExpense, findQuickExpenses, type QuickDeps } from "./client";
import { QuickError } from "./errors";
import { isDividedLike, isRead, planInvoiceChange, type WantedInvoice } from "./invoice-lines";
import { costTypesOf } from "./project-types";
import type { QuickSender } from "./sends";
import { updateQuickExpense, uploadQuickExpense } from "./writer";

/**
 * An accepted contractor invoice: the item it is in QUiCK, or the PDF when there is none, divided by the
 * hours of the submitted timesheet. One invoice may be for several months, which are added up.
 *
 * A cancellation is not sent. It only belongs in the books next to the invoice it cancels, and that
 * one was never accepted here.
 */
export const sendInvoice: QuickSender = async ({ memberId, documentKey }, deps) => {
  const accepted = (
    await prisma.contractorInvoice.findMany({
      where: {
        ...{ status: "ACCEPTED", role: { not: "CANCELLATION" } },
        timesheet: { contractorMemberId: memberId },
      },
      orderBy: { reviewedAt: "desc" },
      select: {
        ...{ invoiceNumber: true, timesheetRevisionId: true },
        document: { select: { storageBucket: true, storageKey: true, originalFilename: true } },
        timesheetRevision: { select: { currencyCode: true } },
      },
    })
  ).filter(({ invoiceNumber }) => invoiceNumberKey(invoiceNumber) === documentKey);
  const [latest] = accepted;
  if (!latest) return null;

  const pairing = await prisma.quickMemberPairing.findUnique({ where: { memberId } });
  const partnerId = pairing?.partnerId ?? null;
  if (partnerId === null) throw new QuickError("partner_unpaired");
  const { invoiceNumber, document } = latest;
  const { currencyCode } = latest.timesheetRevision;
  if (accepted.some((invoice) => invoice.timesheetRevision.currencyCode !== currencyCode)) {
    throw new QuickError("amount_differs");
  }

  const centsByType = await divideByHours(
    accepted.map(({ timesheetRevisionId }) => timesheetRevisionId),
    { currencyCode, deps },
  );
  const wanted = (quickIdOf: (costTypeId: string) => number | null): WantedInvoice => ({
    ...{ partnerId, invoiceNumber, currencyCode },
    shares: [...centsByType].map(([id, cents]) => ({ quickId: quickIdOf(id), cents })),
  });

  return {
    costTypeIds: [...centsByType.keys()],

    async find(expenseId) {
      // One that was deleted there may have been uploaded again by hand.
      const known = expenseId === null ? null : await fetchQuickExpense(expenseId, deps);
      const expense =
        known ??
        (await findItem(
          wanted(() => null),
          deps,
        ));
      if (!expense) return null;
      if (expense.isExcluded) throw new QuickError("excluded");
      // While the file is being read, nothing on it can be changed yet either.
      const isLocked = isRead(expense) && !expense.isEditable;
      if (!isLocked) return { expenseId: expense.id, isLocked, difference: null };

      const types = await prisma.quickCostType.findMany({
        where: { id: { in: [...centsByType.keys()] } },
        select: { id: true, quickId: true },
      });
      const quickIds = new Map(types.map(({ id, quickId }) => [id, quickId]));
      const { shares } = wanted((id) => quickIds.get(id) ?? null);
      const difference = isDividedLike(expense, shares) ? null : "locked_differs";
      return { expenseId: expense.id, isLocked, difference };
    },

    async prepareUpload() {
      const { storageBucket: bucket, storageKey: key, originalFilename: filename } = document;
      const { body } = await (deps.storage ?? getObjectStorage)().getObject({ bucket, key });
      return () => uploadQuickExpense({ filename, bytes: body }, deps);
    },

    async book(expenseId, quickIdOf) {
      const expense = await fetchQuickExpense(expenseId, deps);
      if (!expense) throw new QuickError("unclear");
      const change = planInvoiceChange(expense, wanted(quickIdOf));
      if (!change) return;
      const after = await updateQuickExpense(expenseId, change, deps);
      // The answer has to say that it is divided like this now.
      if (planInvoiceChange(after, wanted(quickIdOf))) throw new QuickError("unclear");
    },
  };
};

/** The one item in QUiCK with this partner and number. */
async function findItem(
  { partnerId, invoiceNumber, currencyCode, shares }: WantedInvoice,
  deps: QuickDeps,
) {
  const similar = await findQuickExpenses(invoiceNumber, deps);
  const key = invoiceNumberKey(invoiceNumber);
  const own = similar.filter(
    (expense) => expense.partnerId === partnerId && invoiceNumberKey(expense.invoiceNumber) === key,
  );
  const counted = own.filter(({ isExcluded }) => !isExcluded);
  if (counted.length > 1) throw new QuickError("several_items");
  const match = counted[0] ?? own[0];
  if (match) {
    const expense = await fetchQuickExpense(match.id, deps);
    if (!expense) throw new QuickError("unavailable");
    return expense;
  }

  // Someone else may use the same number. The same amount too, or no partner, is this very invoice
  // under a wrong name or with another sign in its number, and must not be uploaded next to it.
  const cents = shares.reduce((sum, share) => sum + share.cents, 0);
  const netOf = (expense: (typeof similar)[number]) =>
    expense.assignments.reduce((sum, { netCents }) => sum + netCents, 0);
  const isThisOne = similar.some(
    (expense) =>
      expense.partnerId === null ||
      (expense.currencyCode === currencyCode && Math.abs(netOf(expense) - cents) <= 100),
  );
  if (isThisOne) throw new QuickError("details_differ");
  return null;
}

/** The lines the timesheets were submitted with, never live entries, added up by cost type. */
async function divideByHours(
  revisionIds: string[],
  { currencyCode, deps }: { currencyCode: string; deps: QuickDeps },
) {
  const snapshot = await prisma.timesheetSnapshotLine.groupBy({
    by: ["timesheetRevisionId", "projectId"],
    where: { timesheetRevisionId: { in: revisionIds } },
    _sum: { durationMinutes: true, lineAmount: true },
  });
  const lines = revisionIds.flatMap(
    (revisionId) =>
      splitTimesheet({
        currencyCode,
        lines: snapshot
          .filter(({ timesheetRevisionId }) => timesheetRevisionId === revisionId)
          .map(({ projectId, _sum }) => ({
            ...{ projectId, minutes: _sum.durationMinutes ?? 0 },
            cents: Math.round(Number(_sum.lineAmount ?? 0) * 100),
          })),
      }).lines,
  );
  const paid = lines.filter(({ cents }) => cents !== 0);
  const typeByProject = await costTypesOf(
    [...new Set(paid.map(({ projectId }) => projectId))],
    deps,
  );

  const centsByType = new Map<string, number>();
  for (const { projectId, cents } of paid) {
    const type = typeByProject.get(projectId)!;
    centsByType.set(type, (centsByType.get(type) ?? 0) + cents);
  }
  return centsByType;
}
