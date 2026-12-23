import { z } from "zod";

import {
  acceptInvoiceForAdmin,
  approveTimesheetForAdmin,
  getTimesheetReviewForAdmin,
  listTimesheetsForAdmin,
  rejectInvoiceForAdmin,
  rejectTimesheetForAdmin,
} from "@/src/server/timesheets";

import type { McpActor } from "../../actor";
import { fail, ok } from "../../results";
import { isoDate } from "../../schemas/common";
import { durationText } from "../time/shared";
import {
  adminReadTool,
  adminWriteTool,
  invoiceId,
  memberIds,
  month,
  page,
  projectIds,
  reason,
  timesheetId,
} from "./shared";

const timesheetStatus = z.enum([
  "SUBMITTED",
  "APPROVED",
  "REJECTED",
  "INVOICED",
  "INVOICE_REJECTED",
  "ACCEPTED",
  "PAID",
]);

const timesheetSummary = z
  .object({
    id: z.string(),
    memberId: z.string(),
    memberName: z.string(),
    periodStart: isoDate,
    periodEnd: isoDate,
    status: z.string(),
    revisionNumber: z.number().int(),
    minutes: z.number().int(),
    minutesText: z.string(),
    amount: z.string(),
    currencyCode: z.string(),
    submittedAt: z.string().nullable(),
    rejectionReason: z.string().nullable(),
  })
  .strict();

type SummarySource = {
  id: string;
  contractorMemberId: string;
  contractorName: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  revisionNumber: number;
  totalMinutes: number;
  totalAmount: string;
  currencyCode: string;
  submittedAt: string | null;
  rejectionReason: string | null;
};

function toSummary(row: SummarySource, actor: McpActor) {
  return {
    id: row.id,
    memberId: row.contractorMemberId,
    memberName: row.contractorName,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    status: row.status,
    revisionNumber: row.revisionNumber,
    minutes: row.totalMinutes,
    minutesText: durationText(row.totalMinutes, actor),
    amount: row.totalAmount,
    currencyCode: row.currencyCode,
    submittedAt: row.submittedAt,
    rejectionReason: row.rejectionReason,
  };
}

function summaryLine(row: z.infer<typeof timesheetSummary>) {
  return `${row.memberName}  ${row.periodStart.slice(0, 7)}  ${row.status}  ${row.minutesText}  ${row.amount} ${row.currencyCode}  (${row.id})`;
}

export const listTimesheetsTool = adminReadTool({
  name: "admin_list_timesheets",
  title: "List timesheets",
  description: `List contractors' monthly timesheets with status, hours and amount, 25 per page.

SUBMITTED waits for approval; INVOICED waits for the invoice to be checked; ACCEPTED waits for payment. A month nobody submitted has no timesheet and does not appear. Paid ones are left out unless \`includePaid\` is true or PAID is among \`statuses\`.`,
  inputSchema: z
    .object({
      statuses: z.array(timesheetStatus).min(1).optional(),
      month: month.optional(),
      memberIds,
      projectIds,
      includePaid: z.boolean().default(false),
      page,
    })
    .strict(),
  outputSchema: z
    .object({
      timesheets: z.array(timesheetSummary),
      page: z.number().int(),
      totalPages: z.number().int(),
      totalItems: z.number().int(),
    })
    .strict(),
  async run(args, actor) {
    const includePaid = args.includePaid || args.statuses?.includes("PAID");
    const result = await listTimesheetsForAdmin({
      ...(args.statuses ? { status: args.statuses } : {}),
      ...(args.month ? { month: args.month } : {}),
      ...(args.memberIds ? { contractor: args.memberIds } : {}),
      ...(args.projectIds ? { project: args.projectIds } : {}),
      ...(includePaid ? { includePaid: "1" } : {}),
      page: String(args.page),
      pageSize: "25",
    });
    const structured = {
      timesheets: result.rows.map((row) => toSummary(row, actor)),
      page: result.filters.page,
      totalPages: result.totalPages,
      totalItems: result.totalItems,
    };

    return ok(structured, [
      ...structured.timesheets.map(summaryLine),
      `Page ${structured.page} of ${structured.totalPages}, ${structured.totalItems} in total.`,
    ]);
  },
});

export const getTimesheetTool = adminReadTool({
  name: "admin_get_timesheet",
  title: "Get one timesheet",
  description: `One timesheet's current revision: hours and amount per project, its invoices, and the history of decisions.

Read this before deciding on it. A project with trackingMode DECLARED has one monthly figure, and \`hasDeclaredProof\` says whether the proof document was uploaded. Compare the invoice's \`declaredAmount\` with the timesheet's \`amount\`. The invoice file itself is only in the web app, so nothing here confirms what the document says.`,
  inputSchema: z.object({ timesheetId }).strict(),
  outputSchema: z
    .object({
      timesheet: timesheetSummary,
      projects: z.array(
        z
          .object({
            projectId: z.string(),
            projectName: z.string(),
            minutes: z.number().int(),
            minutesText: z.string(),
            amount: z.string(),
            currencyCode: z.string(),
            entryCount: z.number().int(),
            trackingMode: z.string(),
            hasDeclaredProof: z.boolean(),
          })
          .strict(),
      ),
      invoices: z.array(
        z
          .object({
            id: z.string(),
            invoiceNumber: z.string(),
            status: z.string(),
            role: z.string(),
            declaredAmount: z.string(),
            currencyCode: z.string(),
            uploadedAt: z.string(),
            rejectionReason: z.string().nullable(),
          })
          .strict(),
      ),
      history: z.array(
        z
          .object({
            event: z.string(),
            byName: z.string(),
            reason: z.string().nullable(),
            at: z.string(),
          })
          .strict(),
      ),
    })
    .strict(),
  async run(args, actor) {
    const review = await getTimesheetReviewForAdmin(args.timesheetId);

    if (!review) {
      return fail("NOT_FOUND", "No timesheet has that id.", { timesheetId: args.timesheetId });
    }

    const structured = {
      timesheet: toSummary(review, actor),
      projects: review.projects.map((project) => ({
        projectId: project.projectId,
        projectName: project.projectName,
        minutes: project.totalMinutes,
        minutesText: durationText(project.totalMinutes, actor),
        amount: project.totalAmount,
        currencyCode: project.currencyCode,
        entryCount: project.entryCount,
        trackingMode: project.trackingMode,
        hasDeclaredProof: project.declaredProof !== null,
      })),
      invoices: review.invoices.map((invoice) => ({
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        status: invoice.status,
        role: invoice.role,
        declaredAmount: invoice.declaredAmount,
        currencyCode: invoice.currencyCode,
        uploadedAt: invoice.uploadedAt,
        rejectionReason: invoice.rejectionReason,
      })),
      history: review.events.map((event) => ({
        event: event.eventType,
        byName: event.actorName,
        reason: event.reason,
        at: event.createdAt,
      })),
    };

    return ok(structured, [
      summaryLine(structured.timesheet),
      ...structured.projects.map(
        (project) =>
          `${project.projectName}  ${project.minutesText}  ${project.amount} ${project.currencyCode}`,
      ),
      ...structured.invoices.map(
        (invoice) =>
          `Invoice ${invoice.invoiceNumber}  ${invoice.status}  ${invoice.declaredAmount} ${invoice.currencyCode}  (${invoice.id})`,
      ),
    ]);
  },
});

const decision = z.object({ timesheet: timesheetSummary }).strict();

/** The timesheet as it stands after the decision, from the same read the review tool uses. */
async function decided(actor: McpActor, id: string, sentence: string) {
  const review = await getTimesheetReviewForAdmin(id);

  if (!review) return fail("NOT_FOUND", "The decision was saved but the timesheet is unreadable.");

  const timesheet = toSummary(review, actor);

  return ok({ timesheet }, [sentence, summaryLine(timesheet)]);
}

function act(actor: McpActor) {
  return { actorMemberId: actor.member.id, requestMetadata: actor.requestMetadata };
}

export const approveTimesheetTool = adminWriteTool({
  name: "admin_approve_timesheet",
  title: "Approve timesheet",
  description: `Approve one submitted timesheet. The contractor is told and can then upload an invoice for its amount.

Call \`admin_get_timesheet\` first and tell the admin whose it is, the month, the hours and the amount. Only for a timesheet the admin named or picked: "approve the ones that look fine" is their judgement to make, not yours. Approval cannot be undone here. Fails with \`INVALID_STATE\` unless the status is SUBMITTED.`,
  inputSchema: z.object({ timesheetId }).strict(),
  outputSchema: decision,
  async run(args, actor) {
    await approveTimesheetForAdmin({ timesheetId: args.timesheetId, ...act(actor) });

    return decided(actor, args.timesheetId, "Approved.");
  },
});

export const rejectTimesheetTool = adminWriteTool({
  name: "admin_reject_timesheet",
  title: "Reject timesheet",
  description: `Send one submitted timesheet back to the contractor for correction. Its month unlocks so the hours can be changed and submitted again, and the contractor gets \`reason\`.

Fails with \`INVALID_STATE\` unless the status is SUBMITTED.`,
  inputSchema: z.object({ timesheetId, reason }).strict(),
  outputSchema: decision,
  async run(args, actor) {
    await rejectTimesheetForAdmin({
      timesheetId: args.timesheetId,
      reason: args.reason,
      ...act(actor),
    });

    return decided(actor, args.timesheetId, "Rejected.");
  },
});

export const acceptInvoiceTool = adminWriteTool({
  name: "admin_accept_invoice",
  title: "Accept invoice",
  description: `Accept the uploaded invoice of a timesheet, which makes it ready for payment. This pays nothing: payments happen outside this app, and marking one as paid is only possible in the web app.

These tools cannot open the invoice file. Ask the admin to confirm they have checked the document itself, and tell them if \`declaredAmount\` differs from the timesheet's amount. Fails with \`INVALID_STATE\` unless the invoice is waiting for review.`,
  inputSchema: z.object({ timesheetId, invoiceId }).strict(),
  outputSchema: decision,
  async run(args, actor) {
    await acceptInvoiceForAdmin({
      timesheetId: args.timesheetId,
      invoiceId: args.invoiceId,
      ...act(actor),
    });

    return decided(actor, args.timesheetId, "Invoice accepted.");
  },
});

export const rejectInvoiceTool = adminWriteTool({
  name: "admin_reject_invoice",
  title: "Reject invoice",
  description: `Reject the uploaded invoice of a timesheet. The contractor gets \`reason\` and has to upload a cancellation and a replacement; the approved hours stay as they are.

Fails with \`INVALID_STATE\` unless the invoice is waiting for review.`,
  inputSchema: z.object({ timesheetId, invoiceId, reason }).strict(),
  outputSchema: decision,
  async run(args, actor) {
    await rejectInvoiceForAdmin({
      timesheetId: args.timesheetId,
      invoiceId: args.invoiceId,
      reason: args.reason,
      ...act(actor),
    });

    return decided(actor, args.timesheetId, "Invoice rejected.");
  },
});
