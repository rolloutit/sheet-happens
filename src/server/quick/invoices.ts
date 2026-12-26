import { splitTimesheet } from "@/src/server/cost-split";
import { prisma } from "@/src/server/db/client";
import { fetchMnbRate } from "@/src/server/exchange-rates/mnb";
import { readInvoiceDays } from "@/src/server/invoices/invoice-dates";
import { invoiceNumberKey, isUsableInvoiceNumber } from "@/src/server/invoices/invoice-number";
import { getObjectStorage } from "@/src/server/storage";
import { formatDateOnly, getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";

import { fetchQuickExpense, type QuickDeps, type QuickExpenseDetail } from "./client";
import { QuickError } from "./errors";
import { findInvoiceItem } from "./find-invoice";
import { hasNoAmount, lacksDays, noonOf, planDays, rateDayOf, withAmounts } from "./invoice-fill";
import {
  isDividedLike,
  isRead,
  planInvoiceChange,
  READING_TIME_MS,
  roundingOf,
  type WantedInvoice,
} from "./invoice-lines";
import { costTypesOf } from "./project-types";
import { readInvoiceText } from "./same-invoice";
import type { QuickSender } from "./sends";
import { updateQuickExpense, uploadQuickExpense, type QuickExpenseChange } from "./writer";

/** Its days are Hungarian ones, whoever sends it. */
const COMPANY_TIMEZONE = "Europe/Budapest";

/**
 * An accepted contractor invoice: the item it is in QUiCK, or the PDF when there is none, divided by the
 * hours of the submitted timesheet. One invoice may be for several months, which are added up.
 *
 * A cancellation is not sent. It only belongs in the books next to the invoice it cancels, and that
 * one was never accepted here.
 */
export const sendInvoice: QuickSender = async (row, deps) => {
  const { memberId, documentKey, confirmedExpenseId, otherExpenseIds } = row;
  const accepted = (
    await prisma.contractorInvoice.findMany({
      where: {
        ...{ status: "ACCEPTED", role: { not: "CANCELLATION" } },
        timesheet: { contractorMemberId: memberId },
      },
      orderBy: { reviewedAt: "desc" },
      select: {
        ...{ invoiceNumber: true, timesheetRevisionId: true, createdAt: true },
        document: { select: { storageBucket: true, storageKey: true, originalFilename: true } },
        timesheetRevision: { select: { currencyCode: true } },
        timesheet: { select: { periodStart: true, periodEnd: true } },
      },
    })
  ).filter(({ invoiceNumber }) => invoiceNumberKey(invoiceNumber) === documentKey);
  const [latest] = accepted;
  if (!latest) return null;
  // It finds nothing in QUiCK, so the PDF would be there twice. Two invoices with the same account
  // number instead of theirs would even be added up as one.
  if (!isUsableInvoiceNumber(latest.invoiceNumber)) throw new QuickError("invalid_number");

  const pairing = await prisma.quickMemberPairing.findUnique({ where: { memberId } });
  const partnerId = pairing?.partnerId ?? null;
  if (partnerId === null) throw new QuickError("partner_unpaired");
  const { invoiceNumber, document } = latest;
  const { currencyCode } = latest.timesheetRevision;
  if (accepted.some((invoice) => invoice.timesheetRevision.currencyCode !== currencyCode)) {
    throw new QuickError("amount_differs");
  }

  const { centsByType, roundingCents } = await divideByHours(
    accepted.map(({ timesheetRevisionId }) => timesheetRevisionId),
    { currencyCode, deps },
  );
  const wanted = (quickIdOf: (costTypeId: string) => number | null): WantedInvoice => ({
    ...{ partnerId, invoiceNumber, currencyCode, roundingCents },
    shares: [...centsByType].map(([id, cents]) => ({ quickId: quickIdOf(id), cents })),
  });

  const readOwnFile = async () => {
    const { storageBucket: bucket, storageKey: key } = document;
    return (await (deps.storage ?? getObjectStorage)().getObject({ bucket, key })).body;
  };
  const since = accepted.map(({ timesheet }) => formatDateOnly(timesheet.periodStart)).sort()[0]!;
  const until = accepted
    .map(({ timesheet }) => formatDateOnly(timesheet.periodEnd))
    .sort()
    .at(-1)!;

  /** What our own file says about what QUiCK left empty on it, or misread. */
  const fillIn = async (
    expense: QuickExpenseDetail,
    split: WantedInvoice,
    { isBookedBefore }: { isBookedBefore: boolean },
  ) => {
    const isEmpty = hasNoAmount(expense);
    if (isBookedBefore && !isEmpty && !lacksDays(expense)) return null;
    const { text, isWhole, isPicture } = await readInvoiceText(await readOwnFile(), deps);
    const uploadedOn = getTodayIsoInTimezone(COMPANY_TIMEZONE, latest.createdAt);
    const days = readInvoiceDays(text, {
      ...{ invoiceNumber, period: { start: since, end: until }, uploadedOn },
    });
    const isReadWell = isWhole && !isPicture;
    // What was not read, or not read well, may say when to pay.
    days.hasNoTerm &&= isReadWell;
    return {
      ...{ isEmpty, performedOn: days.performedOn },
      expense: isEmpty ? withAmounts(expense, split, text) : expense,
      // Once it was booked, another day there is somebody's decision.
      days: planDays(expense, days, isReadWell && !isBookedBefore ? { since, uploadedOn } : null),
    };
  };

  return {
    costTypeIds: [...centsByType.keys()],

    async find(expenseId) {
      // One that was deleted there may have been uploaded again by hand.
      const known = expenseId === null ? null : await fetchQuickExpense(expenseId, deps);
      const expense =
        known ??
        (await findInvoiceItem(
          { memberId, wanted: wanted(() => null), since, otherExpenseIds, readOwnFile },
          deps,
        ));
      if (!expense) return null;
      if (expense.isExcluded) {
        throw new QuickError("excluded", expense.id === confirmedExpenseId ? expense.id : null);
      }
      // While the file is being read, nothing on it can be changed yet either.
      const isLocked = isRead(expense) && !expense.isEditable;
      if (!isLocked) return { expenseId: expense.id, isLocked, difference: null };

      const types = await prisma.quickCostType.findMany({
        where: { id: { in: [...centsByType.keys()] } },
        select: { id: true, quickId: true },
      });
      const quickIds = new Map(types.map(({ id, quickId }) => [id, quickId]));
      const { shares } = wanted((id) => quickIds.get(id) ?? null);
      const difference = isDividedLike(expense, shares, roundingCents) ? null : "locked_differs";
      return { expenseId: expense.id, isLocked, difference };
    },

    async prepareUpload() {
      const bytes = await readOwnFile();
      return () => uploadQuickExpense({ filename: document.originalFilename, bytes }, deps);
    },

    async book(expenseId, quickIdOf, { isOwnUpload, isBookedBefore, uploadedMsAgo, now }) {
      const expense = await fetchQuickExpense(expenseId, deps);
      if (!expense) throw new QuickError("unclear");
      const split = wanted(quickIdOf);
      const isConfirmed = expenseId === confirmedExpenseId;
      if (hasNoAmount(expense) && (uploadedMsAgo < READING_TIME_MS || !expense.isEditable)) {
        throw new QuickError("not_read_yet");
      }
      // On what somebody else entered only the split is ours, and an exchange rate that is missing.
      const filled = isOwnUpload ? await fillIn(expense, split, { isBookedBefore }) : null;
      const change: QuickExpenseChange = {
        ...planInvoiceChange(filled?.expense ?? expense, split, {
          ...{ isConfirmed, isFilledIn: filled?.isEmpty },
        }),
        ...filled?.days,
      };
      // The rate that is there belongs to the day that was misread.
      const isMoved = expense.fulfilledOn !== null && change.fulfilled_at !== undefined;
      const rateDay = rateDayOf(
        isMoved ? { ...expense, fulfilledOn: null, hasExchangeRate: false } : expense,
        filled?.performedOn ?? null,
      );
      const today = getTodayIsoInTimezone(COMPANY_TIMEZONE, now);
      const rate =
        rateDay && (await fetchMnbRate(currencyCode, rateDay, { today, fetch: deps.fetch }));
      if (rate) {
        change.exchange_rate = rate.rate;
        // QUiCK names the day the rate is valid on, also when it was published before a weekend.
        change.exchange_date = rateDay > today ? rate.publishedOn : rateDay;
      } else if (rateDay && isMoved) {
        // The next attempt can only tell that the rate is wrong as long as the days are.
        for (const day of ["created_at", "fulfilled_at", "due_at"] as const) delete change[day];
      }

      if (Object.keys(change).length > 0) {
        const after = await updateQuickExpense(expenseId, change, deps);
        // The answer has to say that it is divided like this now.
        if (planInvoiceChange(after, split, { isConfirmed })) throw new QuickError("unclear");
        reportLost(change, after);
      }
      // The split does not have to wait for it. The next attempt has only the rate to write.
      if (rateDay && !rate) throw new QuickError("rate_unavailable");
    },
  };
};

/** The split is there, so this is no reason to try again. */
function reportLost(change: QuickExpenseChange, after: QuickExpenseDetail) {
  const shown = (day: string | null) => day && noonOf(day);
  const lost = [
    change.created_at && change.created_at !== shown(after.issuedOn) && "issue",
    change.fulfilled_at && change.fulfilled_at !== shown(after.fulfilledOn) && "performance",
    change.due_at && change.due_at !== shown(after.dueOn) && "due",
    change.exchange_date && !after.hasExchangeRate && "exchange rate",
  ].filter(Boolean);
  if (lost.length > 0) console.warn("[quick] Sent, but not shown by QUiCK:", lost.join(", "));
}

/** The lines the timesheets were submitted with, never live entries, added up by cost type. */
async function divideByHours(
  revisionIds: string[],
  { currencyCode, deps }: { currencyCode: string; deps: QuickDeps },
) {
  const snapshot = await prisma.timesheetSnapshotLine.groupBy({
    by: ["timesheetRevisionId", "projectId", "hourlyRate"],
    where: { timesheetRevisionId: { in: revisionIds } },
    _sum: { durationMinutes: true, lineAmount: true },
    _count: true,
  });
  const hours = snapshot.map(({ timesheetRevisionId, projectId, hourlyRate, _sum, _count }) => ({
    ...{ timesheetRevisionId, projectId, hourlyRateCents: Math.round(Number(hourlyRate) * 100) },
    ...{ entries: _count, minutes: _sum.durationMinutes ?? 0 },
    cents: Math.round(Number(_sum.lineAmount ?? 0) * 100),
  }));
  const lines = revisionIds.flatMap(
    (revisionId) =>
      splitTimesheet({
        currencyCode,
        lines: hours.filter(({ timesheetRevisionId }) => timesheetRevisionId === revisionId),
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
  return { centsByType, roundingCents: roundingOf(hours, currencyCode) };
}
