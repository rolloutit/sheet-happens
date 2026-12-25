import { prisma } from "@/src/server/db/client";
import { getObjectStorage } from "@/src/server/storage";
import { parseDateOnly } from "@/src/server/time-tracking/dates";

import { fetchQuickExpense, findQuickPayslips, type QuickDeps } from "./client";
import { monthCode, payslipInitials } from "./compare";
import { QuickError } from "./errors";
import { isDividedLike, isRead } from "./invoice-lines";
import {
  initialsOf,
  isDone,
  pickPayslipItem,
  planPayslipChange,
  type PayslipTemplate,
  type WantedPayslip,
} from "./payslip-item";
import type { QuickSender } from "./sends";
import { updateQuickExpense, uploadQuickExpense } from "./writer";

/** How far back an earlier payslip is looked for, to fill in a new one from. */
const TEMPLATE_MONTHS = 3;

/**
 * An employee's payslip with the split an admin approved, which is booked as it stands: nothing is
 * worked out again here. Without an approval nothing is sent, so replacing the file takes it back.
 */
export const sendPayslip: QuickSender = async ({ memberId, documentKey: month }, deps) => {
  const payslip = await prisma.payslip.findUnique({
    where: {
      employeeMemberId_periodStart: {
        ...{ employeeMemberId: memberId, periodStart: parseDateOnly(`${month}-01`) },
      },
    },
    select: {
      document: { select: { storageBucket: true, storageKey: true, originalFilename: true } },
      employee: {
        select: {
          ...{ firstName: true, lastName: true, displayName: true },
          quickMemberPairing: { select: { partnerId: true } },
        },
      },
      quickApproval: {
        select: {
          ...{ grossAmount: true, currencyCode: true },
          shares: { select: { costTypeId: true, amount: true } },
        },
      },
    },
  });
  if (!payslip?.quickApproval) return null;
  const { document, employee, quickApproval } = payslip;
  const partnerId = employee.quickMemberPairing?.partnerId ?? null;
  if (partnerId === null) throw new QuickError("partner_unpaired");

  const shares = quickApproval.shares.map(({ costTypeId, amount }) => ({
    ...{ costTypeId, cents: Math.round(Number(amount) * 100) },
  }));
  const wanted = (quickIdOf: (costTypeId: string) => number | null): WantedPayslip => ({
    ...{ partnerId, month, currencyCode: quickApproval.currencyCode },
    shares: shares.map(({ costTypeId, cents }) => ({ quickId: quickIdOf(costTypeId), cents })),
  });
  const costTypeIds = shares.map(({ costTypeId }) => costTypeId);
  const initials = initialsOf(employee);

  async function findItem() {
    const [others, sends, items] = await Promise.all([
      prisma.member.findMany({
        where: { id: { not: memberId } },
        select: { displayName: true, quickMemberPairing: { select: { partnerId: true } } },
      }),
      prisma.quickSend.findMany({
        where: {
          isOwnUpload: true,
          expenseId: { not: null },
          NOT: { memberId, kind: "PAYSLIP", documentKey: month },
        },
        select: { expenseId: true },
      }),
      // Payslips are sometimes made some days before the month is over.
      findQuickPayslips(monthCode(month), `${month}-20`, deps),
    ]);
    return pickPayslipItem(items, {
      ...{ partnerId: partnerId!, month, initials, memberName: employee.displayName },
      grossCents: shares.reduce((sum, { cents }) => sum + cents, 0),
      others: others.map(({ displayName, quickMemberPairing }) => ({
        ...{ memberName: displayName, partnerId: quickMemberPairing?.partnerId ?? null },
      })),
      ownUploadIds: new Set(sends.map(({ expenseId }) => expenseId!)),
    });
  }

  return {
    costTypeIds,

    async find(expenseId) {
      // One that was deleted there may have been uploaded again by hand.
      let expense = expenseId === null ? null : await fetchQuickExpense(expenseId, deps);
      if (!expense) {
        const itemId = await findItem();
        if (itemId === null) return null;
        expense = await fetchQuickExpense(itemId, deps);
        if (!expense) throw new QuickError("unavailable");
      }
      if (expense.isExcluded) throw new QuickError("excluded");
      const isLocked = isRead(expense) && !expense.isEditable;
      if (!isLocked) return { expenseId: expense.id, isLocked, difference: null };

      const types = await prisma.quickCostType.findMany({
        where: { id: { in: costTypeIds } },
        select: { id: true, quickId: true },
      });
      const quickIds = new Map(types.map(({ id, quickId }) => [id, quickId]));
      const isSame = isDividedLike(expense, wanted((id) => quickIds.get(id) ?? null).shares);
      return { expenseId: expense.id, isLocked, difference: isSame ? null : "locked_differs" };
    },

    async prepareUpload() {
      const { storageBucket: bucket, storageKey: key, originalFilename: filename } = document;
      const { body } = await (deps.storage ?? getObjectStorage)().getObject({ bucket, key });
      return () => uploadQuickExpense({ filename, bytes: body }, deps);
    },

    async book(expenseId, quickIdOf, origin) {
      const expense = await fetchQuickExpense(expenseId, deps);
      if (!expense) throw new QuickError("unclear");
      const split = wanted(quickIdOf);
      const blank = { invoiceNumber: `${initials}${monthCode(month)}`, tagIds: [] };
      // Refuses what cannot be written yet, before anything else is asked.
      const template = { ...blank, currencyId: 0, vatId: null };
      if (!planPayslipChange(expense, split, template, origin)) return;

      const change = planPayslipChange(
        expense,
        split,
        await templateOf({ partnerId, month, initials }, deps),
        origin,
      );
      if (!change) return;
      const after = await updateQuickExpense(expenseId, change, deps);
      // The answer has to say that it is this payslip now.
      if (!isDone(after, split)) throw new QuickError("unclear");
    },
  };
};

/**
 * What the last payslips in QUiCK say: the person's own one first, and for the ids of the currency and
 * the 0% rate anybody's. The ids are the company's own, and QUiCK has no list of them to ask for.
 */
async function templateOf(
  { partnerId, month, initials }: { partnerId: number; month: string; initials: string },
  deps: QuickDeps,
): Promise<PayslipTemplate> {
  const template = { initials, currencyId: null, vatId: null, tagIds: [] } as {
    initials: string;
    currencyId: number | null;
    vatId: number | null;
    tagIds: readonly number[];
  };
  // Not a contractor's: a number of the same form there may stand for another kind of rate.
  const pairings = await prisma.quickMemberPairing.findMany({
    where: { member: { payslips: { some: {} } } },
    select: { partnerId: true },
  });
  const partners = new Set(pairings.map((pairing) => pairing.partnerId));

  for (let back = 1; back <= TEMPLATE_MONTHS; back += 1) {
    const earlier = monthBefore(month, back);
    const payslips = (await findQuickPayslips(monthCode(earlier), null, deps)).filter(
      (item) =>
        !item.isExcluded &&
        item.partnerId !== null &&
        partners.has(item.partnerId) &&
        item.currency?.name === "HUF" &&
        payslipInitials(item.invoiceNumber, earlier) !== null,
    );
    const own = payslips.find((item) => item.partnerId === partnerId);
    const withVat = own?.zeroVatId != null ? own : payslips.find((item) => item.zeroVatId !== null);
    template.currencyId ??= payslips[0]?.currency?.id ?? null;
    template.vatId ??= withVat?.zeroVatId ?? null;
    if (own) {
      template.initials = payslipInitials(own.invoiceNumber, earlier)!;
      template.tagIds = own.tagIds;
      break;
    }
  }
  return {
    ...{ currencyId: template.currencyId, vatId: template.vatId, tagIds: template.tagIds },
    invoiceNumber: `${template.initials}${monthCode(month)}`,
  };
}

function monthBefore(month: string, count: number) {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1 - count, 1)).toISOString().slice(0, 7);
}
