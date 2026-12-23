/* Everyone's monthly paperwork and leave. Admins only, and never an amount on a row. */
import { formatDateRangeLabel } from "@/src/lib/formatting";
import { formatDateOnly } from "@/src/server/time-tracking";

import { findInFiles } from "../files/find-in-files";
import { sharedFilter, withParams } from "../links";
import type { SearchProvider } from "../types";
import {
  invoiceStatusWords,
  monthLabel,
  monthWords,
  timesheetStatusWords,
  typeWords,
} from "../words";
import { adminOnly, liveMember } from "./directory";

const memberSelect = { select: { displayName: true, email: true } } as const;

/** Opens the filtered list, not the PDF: opening that is audited. */
export const payslips: SearchProvider = {
  type: "payslip",
  isAvailable: adminOnly,
  async load({ locale, t, query }, db) {
    const [records, inFile] = await Promise.all([
      db.payslip.findMany({
        where: { employee: liveMember, document: { status: "AVAILABLE", deletedAt: null } },
        select: {
          id: true,
          employeeMemberId: true,
          documentId: true,
          periodStart: true,
          employee: memberSelect,
          document: { select: { originalFilename: true } },
        },
      }),
      findInFiles(db, { query, t }, { type: "PAYSLIP", whose: "everyone" }),
    ]);

    return records.map((payslip) => {
      const date = formatDateOnly(payslip.periodStart);
      const month = date.slice(0, 7);

      return {
        id: payslip.id,
        title: payslip.employee.displayName,
        subtitle: monthLabel(date, locale),
        href: withParams("/admin/payslips", { employeeMemberId: payslip.employeeMemberId, month }),
        words: [
          payslip.employee.email,
          payslip.document.originalFilename,
          typeWords.payslip,
          ...monthWords(payslip.periodStart),
        ],
        notes: [inFile(payslip.documentId)],
        date,
        memberId: payslip.employeeMemberId,
        month,
      };
    });
  },
  moreHref(matches) {
    const filter = sharedFilter(matches);
    return (
      filter &&
      withParams("/admin/payslips", { employeeMemberId: filter.member, month: filter.month })
    );
  },
};

export const timesheets: SearchProvider = {
  type: "timesheet",
  isAvailable: adminOnly,
  async load({ locale, t }, db) {
    const records = await db.timesheet.findMany({
      where: { contractor: liveMember },
      select: {
        id: true,
        contractorMemberId: true,
        periodStart: true,
        status: true,
        contractor: memberSelect,
        currentRevision: { select: { rejectionReason: true } },
        // Everything that takes a reason (rejecting, unlocking, correcting) also writes an event.
        events: { where: { reason: { not: null } }, select: { reason: true } },
      },
    });

    return records.map((timesheet) => {
      const date = formatDateOnly(timesheet.periodStart);

      return {
        id: timesheet.id,
        title: timesheet.contractor.displayName,
        subtitle: [
          monthLabel(date, locale),
          t(`Timesheets.status.${timesheet.status.toLowerCase()}`),
        ].join(" · "),
        href: `/admin/timesheets/${timesheet.id}`,
        words: [
          timesheet.contractor.email,
          typeWords.timesheet,
          timesheetStatusWords[timesheet.status],
          ...monthWords(timesheet.periodStart),
        ],
        notes: [
          {
            text: timesheet.currentRevision?.rejectionReason,
            hint: t("AppShell.command.found.rejectionReason"),
          },
          ...timesheet.events.map(({ reason }) => ({
            text: reason,
            hint: t("AppShell.command.found.history"),
          })),
        ],
        date,
        memberId: timesheet.contractorMemberId,
        month: date.slice(0, 7),
      };
    });
  },
  moreHref(matches) {
    const filter = sharedFilter(matches);
    return (
      filter &&
      withParams("/admin/timesheets", {
        contractor: filter.member,
        month: filter.month,
        // That list hides the paid ones unless told otherwise.
        includePaid: "1",
      })
    );
  },
};

export const invoices: SearchProvider = {
  type: "invoice",
  isAvailable: adminOnly,
  async load({ locale, t, query }, db) {
    const [records, inFile] = await Promise.all([
      db.contractorInvoice.findMany({
        where: { timesheet: { contractor: liveMember }, status: { not: "DELETED" } },
        select: {
          id: true,
          timesheetId: true,
          documentId: true,
          invoiceNumber: true,
          status: true,
          rejectionReason: true,
          document: { select: { originalFilename: true } },
          timesheet: { select: { periodStart: true, contractor: memberSelect } },
        },
      }),
      findInFiles(db, { query, t }, { type: "CONTRACTOR_INVOICE", whose: "everyone" }),
    ]);

    return records.map((invoice) => {
      const { contractor, periodStart } = invoice.timesheet;
      const date = formatDateOnly(periodStart);

      return {
        id: invoice.id,
        title: invoice.invoiceNumber,
        subtitle: [
          contractor.displayName,
          monthLabel(date, locale),
          t(`Timesheets.invoice.status.${invoice.status.toLowerCase()}`),
        ].join(" · "),
        href: `/admin/timesheets/${invoice.timesheetId}`,
        words: [
          contractor.email,
          invoice.document.originalFilename,
          typeWords.invoice,
          invoiceStatusWords[invoice.status],
          ...monthWords(periodStart),
        ],
        notes: [
          {
            text: invoice.rejectionReason,
            hint: t("AppShell.command.found.rejectionReason"),
          },
          inFile(invoice.documentId),
        ],
        date,
      };
    });
  },
};

export const leave: SearchProvider = {
  type: "leave",
  isAvailable: adminOnly,
  async load({ locale, t, query }, db) {
    const [records, inFile] = await Promise.all([
      db.leave.findMany({
        // The same people the leave page lists, so every link finds its row there.
        where: { deletedAt: null, member: { ...liveMember, currentProfile: "EMPLOYEE" } },
        select: {
          id: true,
          memberId: true,
          type: true,
          startDate: true,
          endDate: true,
          note: true,
          attachmentDocumentId: true,
          member: memberSelect,
        },
      }),
      findInFiles(db, { query, t }, { type: "SICK_NOTE", whose: "everyone" }),
    ]);

    return records.map((record) => {
      const start = formatDateOnly(record.startDate);
      const end = formatDateOnly(record.endDate);
      const month = start.slice(0, 7);

      return {
        id: record.id,
        title: record.member.displayName,
        // Not which kind of leave: a palette is opened during screen sharing.
        subtitle: formatDateRangeLabel(start, end, locale),
        href: withParams("/admin/leave", { member: record.memberId, month, hr: "all" }),
        words: [
          record.member.email,
          record.type === "SICK" ? typeWords.sick : typeWords.vacation,
          start,
          end,
          ...monthWords(record.startDate, record.endDate),
        ],
        notes: [
          { text: record.note, hint: t("AppShell.command.found.note") },
          inFile(record.attachmentDocumentId),
        ],
        date: start,
        memberId: record.memberId,
        month,
      };
    });
  },
  moreHref(matches) {
    const filter = sharedFilter(matches);
    return (
      filter &&
      withParams("/admin/leave", { member: filter.member, month: filter.month, hr: "all" })
    );
  },
};

/** The yearly vacation allowance: found by person, year and the note on it. */
export const allowances: SearchProvider = {
  type: "allowance",
  isAvailable: adminOnly,
  async load({ t }, db) {
    const thisYear = new Date().getUTCFullYear();
    const records = await db.leaveAllowance.findMany({
      where: {
        member: { ...liveMember, currentProfile: "EMPLOYEE" },
        // The years its table on the leave page can show.
        year: { gte: thisYear - 1, lte: thisYear + 1 },
      },
      select: { id: true, memberId: true, year: true, note: true, member: memberSelect },
    });

    return records.map(({ id, memberId, year, note, member }) => ({
      id,
      title: member.displayName,
      subtitle: String(year),
      href: withParams("/admin/leave", { member: memberId, year: String(year), hr: "all" }),
      words: [member.email, typeWords.allowance],
      notes: [{ text: note, hint: t("AppShell.command.found.note") }],
      date: `${year}-01-01`,
    }));
  },
};
