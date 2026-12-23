import { z } from "zod";

import { billingFilters } from "@/src/lib/billable";
import { getTimeEntryReportSnapshot } from "@/src/server/reports";
import {
  listTimeEntriesAcrossMembers,
  parseDateOnly,
  sumTimeEntries,
} from "@/src/server/time-tracking";

import { MCP_LIMITS } from "../../config";
import { fail, ok } from "../../results";
import { entryView, isoDate } from "../../schemas/common";
import { durationText, entryLine, toEntryView } from "../time/shared";
import { adminReadTool, currencyTotal, memberIds, projectIds, refuseRange } from "./shared";

const minutesTotal = z
  .object({ minutes: z.number().int(), minutesText: z.string(), entryCount: z.number().int() })
  .strict();

export const listEntriesTool = adminReadTool({
  name: "admin_list_entries",
  title: "List anyone's time entries",
  description: `List time entries of any member, or of everyone, in a date range, oldest first.

\`from\` and \`to\` are both included and may span at most ${MCP_LIMITS.listRangeDays} days. \`rangeTotals\` covers the whole range, not only this page. Pass \`nextCursor\` back as \`cursor\` with the same filters until it is null.

For totals, amounts or a longer period use \`admin_report\` instead of adding up pages. Declared months (one month-sized entry) are left out unless \`includeDeclared\` is true.`,
  inputSchema: z
    .object({
      from: isoDate,
      to: isoDate,
      memberIds,
      projectId: z
        .guid()
        .describe("Optional. Only this project, by id from admin_get_directory.")
        .optional(),
      includeDeclared: z.boolean().default(false).describe("Include monthly declared hours."),
      cursor: z.string().min(1).describe("The nextCursor of the previous page.").optional(),
      limit: z
        .number()
        .int()
        .default(MCP_LIMITS.listPageSize)
        .describe(`Entries per page, 1-${MCP_LIMITS.listPageSizeMax}. Clamped, not refused.`),
    })
    .strict(),
  outputSchema: z
    .object({
      range: z.object({ from: isoDate, to: isoDate }).strict(),
      entries: z.array(entryView.extend({ memberId: z.string(), memberName: z.string() })),
      rangeTotals: minutesTotal,
      nextCursor: z.string().nullable(),
    })
    .strict(),
  async run(args, actor) {
    const refused = refuseRange(args.from, args.to, MCP_LIMITS.listRangeDays);
    if (refused) return refused;

    const filter = {
      members: args.memberIds ?? ("all" as const),
      from: parseDateOnly(args.from),
      to: parseDateOnly(args.to),
      ...(args.projectId ? { projectId: args.projectId } : {}),
      includeDeclared: args.includeDeclared,
    };
    const [page, total] = await Promise.all([
      listTimeEntriesAcrossMembers({
        ...filter,
        ...(args.cursor ? { cursor: args.cursor } : {}),
        limit: Math.min(MCP_LIMITS.listPageSizeMax, Math.max(1, args.limit)),
      }),
      sumTimeEntries(filter),
    ]);
    const structured = {
      range: page.range,
      entries: page.entries.map((row) => ({
        ...toEntryView(row, actor),
        memberId: row.memberId,
        memberName: row.memberName,
      })),
      rangeTotals: {
        minutes: total.minutes,
        minutesText: durationText(total.minutes, actor),
        entryCount: total.entryCount,
      },
      nextCursor: page.nextCursor,
    };

    return ok(structured, [
      ...structured.entries.map((entry) => `${entry.memberName}  ${entryLine(entry)}`),
      `Range total: ${structured.rangeTotals.entryCount} entries, ${structured.rangeTotals.minutesText}.`,
      ...(structured.nextCursor ? [`More entries: cursor=${structured.nextCursor}`] : []),
    ]);
  },
});

export const reportTool = adminReadTool({
  name: "admin_report",
  title: "Report hours and cost",
  description: `Total hours and internal cost for a period, grouped by person or by project: the same figures as the internal report on the Reports page.

At most ${MCP_LIMITS.adminReportRangeDays} days. Amounts are one total per currency and are never converted or added together. \`missingRateEntryCount\` is how many entries had no valid rate, so their cost is missing from the amounts. Declared monthly hours are not part of reports; \`declaredHoursLeftOut\` says how many people and projects that concerns, and the figures are incomplete when it is not zero. \`nonBillableMinutes\` is the part of the total the client is not billed for. It is still worked and paid time, so the amounts include it.`,
  inputSchema: z
    .object({
      from: isoDate,
      to: isoDate,
      groupBy: z.enum(["PERSON", "PROJECT"]).default("PERSON"),
      memberIds,
      projectIds,
      billing: z
        .enum(billingFilters)
        .default("all")
        .describe("Only time the client is billed for, only the rest, or both."),
    })
    .strict(),
  outputSchema: z
    .object({
      range: z.object({ from: isoDate, to: isoDate }).strict(),
      groups: z.array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            minutes: z.number().int(),
            minutesText: z.string(),
            entryCount: z.number().int(),
            percentageOfTotal: z.number(),
            amounts: z.array(currencyTotal),
            missingRateEntryCount: z.number().int(),
          })
          .strict(),
      ),
      totals: minutesTotal.extend({
        amounts: z.array(currencyTotal),
        missingRateEntryCount: z.number().int(),
        nonBillableMinutes: z.number().int(),
      }),
      declaredHoursLeftOut: z
        .object({ memberCount: z.number().int(), projectCount: z.number().int() })
        .strict(),
    })
    .strict(),
  async run(args, actor) {
    const refused = refuseRange(args.from, args.to, MCP_LIMITS.adminReportRangeDays);
    if (refused) return refused;

    const snapshot = await getTimeEntryReportSnapshot({
      periodStart: parseDateOnly(args.from),
      periodEnd: parseDateOnly(args.to),
      mode: "INTERNAL",
      view: args.groupBy === "PERSON" ? "USER" : "PROJECT",
      ...(args.memberIds ? { memberIds: args.memberIds } : {}),
      ...(args.projectIds ? { projectIds: args.projectIds } : {}),
      billing: args.billing,
    });

    // Unreachable: the mode is fixed above. The check is what narrows the snapshot's type.
    if (snapshot.mode !== "INTERNAL") return fail("INTERNAL", "The report could not be built.");

    const structured = {
      range: { from: args.from, to: args.to },
      groups: snapshot.groups.map((group) => ({
        id: group.key,
        name: group.label,
        minutes: group.totalMinutes,
        minutesText: durationText(group.totalMinutes, actor),
        entryCount: group.entryCount,
        percentageOfTotal: group.percentageOfTotal,
        amounts: group.currencyTotals,
        missingRateEntryCount: group.missingRateLineCount,
      })),
      totals: {
        minutes: snapshot.summary.totalMinutes,
        minutesText: durationText(snapshot.summary.totalMinutes, actor),
        entryCount: snapshot.summary.entryCount,
        amounts: snapshot.summary.currencyTotals,
        missingRateEntryCount: snapshot.summary.missingRateLineCount,
        nonBillableMinutes: snapshot.summary.nonBillableMinutes,
      },
      declaredHoursLeftOut: snapshot.exclusions.declaredHours,
    };
    const amountText = (amounts: z.infer<typeof currencyTotal>[]) =>
      amounts.map((total) => `${total.amount} ${total.currencyCode}`).join(" + ") || "no amount";

    return ok(structured, [
      ...structured.groups.map(
        (group) => `${group.name}  ${group.minutesText}  ${amountText(group.amounts)}`,
      ),
      `Total ${args.from} – ${args.to}: ${structured.totals.minutesText}, ${amountText(structured.totals.amounts)}.`,
      `Not billable: ${durationText(structured.totals.nonBillableMinutes, actor)}.`,
      `Entries without a rate: ${structured.totals.missingRateEntryCount}. Members whose declared hours are left out: ${structured.declaredHoursLeftOut.memberCount}.`,
    ]);
  },
});
