/*
 * What everyone finds about themselves. Each query is bound to the viewer's own id, and each
 * provider is there for the profile whose page it links to: the other profile cannot open it.
 */
import { formatDateRangeLabel } from "@/src/lib/formatting";
import { formatDateOnly } from "@/src/server/time-tracking";

import { findInFiles } from "../files/find-in-files";
import { withParams } from "../links";
import type { SearchProvider } from "../types";
import {
  invoiceStatusWords,
  monthLabel,
  monthWords,
  timesheetStatusWords,
  typeWords,
} from "../words";

export const ownLeave: SearchProvider = {
  type: "my-leave",
  isAvailable: ({ profile }) => profile === "EMPLOYEE",
  async load({ viewer, locale, t, query }, db) {
    const [leaves, inFile] = await Promise.all([
      db.leave.findMany({
        where: { memberId: viewer.memberId, deletedAt: null },
        select: {
          id: true,
          type: true,
          startDate: true,
          endDate: true,
          note: true,
          attachmentDocumentId: true,
        },
      }),
      findInFiles(db, { query, t }, { type: "SICK_NOTE", whose: { memberId: viewer.memberId } }),
    ]);

    return leaves.map((leave) => {
      const start = formatDateOnly(leave.startDate);
      const end = formatDateOnly(leave.endDate);

      return {
        id: leave.id,
        // The kind is findable but not on the row: a palette is opened during screen sharing.
        title: formatDateRangeLabel(start, end, locale),
        href: withParams("/leave", { month: start.slice(0, 7), leave: leave.id }),
        words: [
          leave.type === "SICK" ? typeWords.sick : typeWords.vacation,
          start,
          end,
          ...monthWords(leave.startDate, leave.endDate),
        ],
        notes: [
          { text: leave.note, hint: t("AppShell.command.found.note") },
          inFile(leave.attachmentDocumentId),
        ],
        date: start,
      };
    });
  },
};

export const ownPayslips: SearchProvider = {
  type: "my-payslip",
  isAvailable: ({ profile }) => profile === "EMPLOYEE",
  async load({ viewer, locale, t, query }, db) {
    const [payslips, inFile] = await Promise.all([
      db.payslip.findMany({
        where: {
          employeeMemberId: viewer.memberId,
          document: { status: "AVAILABLE", deletedAt: null },
        },
        select: { id: true, periodStart: true, documentId: true },
      }),
      findInFiles(db, { query, t }, { type: "PAYSLIP", whose: { memberId: viewer.memberId } }),
    ]);

    return payslips.map((payslip) => {
      const month = formatDateOnly(payslip.periodStart);

      return {
        id: payslip.id,
        title: monthLabel(month, locale),
        href: withParams("/payslips", { year: month.slice(0, 4) }),
        words: [typeWords.payslip, ...monthWords(payslip.periodStart)],
        notes: [inFile(payslip.documentId)],
        date: month,
      };
    });
  },
};

export const ownTimesheets: SearchProvider = {
  type: "my-timesheet",
  isAvailable: ({ profile }) => profile === "CONTRACTOR",
  async load({ viewer, locale, t }, db) {
    const timesheets = await db.timesheet.findMany({
      where: { contractorMemberId: viewer.memberId },
      select: {
        id: true,
        periodStart: true,
        status: true,
        currentRevision: { select: { rejectionReason: true } },
      },
    });

    return timesheets.map((timesheet) => {
      const month = formatDateOnly(timesheet.periodStart);

      return {
        id: timesheet.id,
        title: monthLabel(month, locale),
        subtitle: t(`Timesheets.status.${timesheet.status.toLowerCase()}`),
        href: withParams("/timesheets", { month: month.slice(0, 7) }),
        words: [
          typeWords.timesheet,
          timesheetStatusWords[timesheet.status],
          ...monthWords(timesheet.periodStart),
        ],
        notes: [
          {
            text: timesheet.currentRevision?.rejectionReason,
            hint: t("AppShell.command.found.rejectionReason"),
          },
        ],
        date: month,
      };
    });
  },
};

export const ownInvoices: SearchProvider = {
  type: "my-invoice",
  isAvailable: ({ profile }) => profile === "CONTRACTOR",
  async load({ viewer, locale, t, query }, db) {
    const [invoices, inFile] = await Promise.all([
      db.contractorInvoice.findMany({
        where: {
          timesheet: { contractorMemberId: viewer.memberId },
          status: { not: "DELETED" },
        },
        select: {
          id: true,
          documentId: true,
          invoiceNumber: true,
          status: true,
          rejectionReason: true,
          timesheet: { select: { periodStart: true } },
        },
      }),
      findInFiles(
        db,
        { query, t },
        { type: "CONTRACTOR_INVOICE", whose: { memberId: viewer.memberId } },
      ),
    ]);

    return invoices.map((invoice) => {
      const month = formatDateOnly(invoice.timesheet.periodStart);

      return {
        id: invoice.id,
        title: invoice.invoiceNumber,
        subtitle: [
          monthLabel(month, locale),
          t(`Timesheets.invoice.status.${invoice.status.toLowerCase()}`),
        ].join(" · "),
        href: withParams("/timesheets", { month: month.slice(0, 7) }),
        words: [
          typeWords.invoice,
          invoiceStatusWords[invoice.status],
          ...monthWords(invoice.timesheet.periodStart),
        ],
        notes: [
          {
            text: invoice.rejectionReason,
            hint: t("AppShell.command.found.rejectionReason"),
          },
          inFile(invoice.documentId),
        ],
        date: month,
      };
    });
  },
};
