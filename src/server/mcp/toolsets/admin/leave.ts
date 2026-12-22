import { z } from "zod";

import { getAttendanceOverview } from "@/src/server/attendance/attendance";
import { ALLOWANCE_FIRST_YEAR, getAllowanceSummaries, listLeaveForAdmin } from "@/src/server/leave";
import { listMemberRatesForAdmin } from "@/src/server/rates";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";

import { ok } from "../../results";
import { isoDate } from "../../schemas/common";
import { durationText } from "../time/shared";
import { adminReadTool, memberIds, month, page } from "./shared";

export const listLeaveTool = adminReadTool({
  name: "admin_list_leave",
  title: "List leave",
  description: `List employees' recorded leave, newest first, 50 per page.

\`month\` keeps leave that touches that month. \`registration\` narrows to what HR has or has not registered yet. Workdays already leave out weekends and public holidays. Sick leave is health data: it is listed as SICK with its dates, without the note or the sick-note document, which are only in the web app.`,
  inputSchema: z
    .object({
      month: month.optional(),
      memberIds,
      type: z.enum(["VACATION", "SICK"]).optional(),
      registration: z.enum(["ALL", "PENDING", "REGISTERED"]).default("ALL"),
      page,
    })
    .strict(),
  outputSchema: z
    .object({
      leave: z.array(
        z
          .object({
            id: z.string(),
            memberId: z.string(),
            memberName: z.string(),
            type: z.enum(["VACATION", "SICK"]),
            startDate: isoDate,
            endDate: isoDate,
            dayPart: z.string(),
            workdays: z.number(),
            note: z.string().nullable(),
            registered: z.boolean(),
          })
          .strict(),
      ),
      page: z.number().int(),
      totalPages: z.number().int(),
      totalItems: z.number().int(),
    })
    .strict(),
  async run(args) {
    const result = await listLeaveForAdmin({
      month: args.month ?? null,
      memberIds: args.memberIds ?? [],
      types: args.type ? [args.type] : [],
      hr: ({ ALL: "all", PENDING: "pending", REGISTERED: "processed" } as const)[args.registration],
      page: args.page,
    });
    const structured = {
      leave: result.rows.map((row) => ({
        id: row.id,
        memberId: row.memberId,
        memberName: row.memberName,
        type: row.kind === "sick" ? ("SICK" as const) : ("VACATION" as const),
        startDate: row.startDate,
        endDate: row.endDate,
        dayPart: row.dayPart,
        workdays: row.workdays,
        note: row.kind === "sick" ? null : row.note,
        registered: row.hrProcessedAt !== null,
      })),
      page: result.page,
      totalPages: result.totalPages,
      totalItems: result.totalItems,
    };

    return ok(structured, [
      ...structured.leave.map(
        (row) =>
          `${row.memberName}  ${row.type}  ${row.startDate} – ${row.endDate}  ${row.workdays} workdays`,
      ),
      `Page ${structured.page} of ${structured.totalPages}, ${structured.totalItems} in total.`,
    ]);
  },
});

const days = z.number().nullable();

export const leaveBalancesTool = adminReadTool({
  name: "admin_leave_balances",
  title: "Get leave balances",
  description: `Each active employee's vacation allowance for a year, in days: allowance, used, planned and remaining. Allowances are kept from ${ALLOWANCE_FIRST_YEAR} on.

\`allowanceDays\` and \`remainingDays\` are null when no allowance is set for that year: say so instead of reporting zero. \`mayBeOverstated\` is true when the year's public holidays are not known, so used and planned may be too high.`,
  inputSchema: z
    .object({
      year: z.number().int().min(ALLOWANCE_FIRST_YEAR).max(2100).describe("Calendar year."),
      memberIds,
    })
    .strict(),
  outputSchema: z
    .object({
      year: z.number().int(),
      balances: z.array(
        z
          .object({
            memberId: z.string(),
            memberName: z.string(),
            allowanceDays: days,
            usedDays: z.number(),
            plannedDays: z.number(),
            remainingDays: days,
            mayBeOverstated: z.boolean(),
          })
          .strict(),
      ),
    })
    .strict(),
  async run(args, actor) {
    const employees = (await listMemberRatesForAdmin()).filter(
      (member) =>
        member.memberProfile === "EMPLOYEE" &&
        member.memberStatus === "ACTIVE" &&
        (!args.memberIds || args.memberIds.includes(member.memberId)),
    );
    const names = new Map(employees.map((member) => [member.memberId, member.memberName]));
    const summaries = await getAllowanceSummaries({
      memberIds: [...names.keys()],
      year: args.year,
      today: getTodayIsoInTimezone(actor.member.timezone),
    });
    const inDays = (halfDays: number | null) => (halfDays === null ? null : halfDays / 2);
    const structured = {
      year: args.year,
      balances: summaries.map((summary) => ({
        memberId: summary.memberId,
        memberName: names.get(summary.memberId) ?? "",
        allowanceDays: inDays(summary.allowanceHalfDays),
        usedDays: summary.usedHalfDays / 2,
        plannedDays: summary.plannedHalfDays / 2,
        remainingDays: inDays(summary.remainingHalfDays),
        mayBeOverstated: summary.holidaysUnknown,
      })),
    };

    return ok(
      structured,
      structured.balances.map(
        (row) =>
          `${row.memberName}: allowance ${row.allowanceDays ?? "not set"}, used ${row.usedDays}, planned ${row.plannedDays}, remaining ${row.remainingDays ?? "unknown"}`,
      ),
    );
  },
});

export const attendanceTool = adminReadTool({
  name: "admin_get_attendance",
  title: "Get attendance record",
  description: `One month of the employees' attendance record: worked time, vacation and sick days per person, and whether an admin has acknowledged it.

These are the hours of the official record, built from the work schedule and leave, NOT the hours people logged on projects; use \`admin_report\` for those. \`changedSinceAcknowledged\` is true when the record differs from what was last acknowledged. Day-by-day detail, corrections and sending it to the accountant are in the web app.`,
  inputSchema: z.object({ month }).strict(),
  outputSchema: z
    .object({
      month: z.string(),
      members: z.array(
        z
          .object({
            memberId: z.string(),
            memberName: z.string(),
            minutes: z.number().int(),
            minutesText: z.string(),
            vacationDays: z.number(),
            sickDays: z.number(),
          })
          .strict(),
      ),
      acknowledged: z
        .object({ at: z.string(), byName: z.string(), changedSinceAcknowledged: z.boolean() })
        .strict()
        .nullable(),
      publicHolidaysKnown: z.boolean(),
    })
    .strict(),
  async run(args, actor) {
    const [year, monthNumber] = args.month.split("-").map(Number) as [number, number];
    const overview = await getAttendanceOverview({ year, months: [monthNumber] });
    const status = overview.months[0];
    const structured = {
      month: args.month,
      members: (status?.month.members ?? []).map((member) => ({
        memberId: member.memberId,
        memberName: `${member.firstName} ${member.lastName}`.trim(),
        minutes: member.totals.minutes,
        minutesText: durationText(member.totals.minutes, actor),
        vacationDays: member.totals.vacationHalfDays / 2,
        sickDays: member.totals.sickHalfDays / 2,
      })),
      acknowledged: status?.acknowledged
        ? {
            at: status.acknowledged.at.toISOString(),
            byName: status.acknowledged.byName,
            changedSinceAcknowledged: status.acknowledged.changed,
          }
        : null,
      publicHolidaysKnown: overview.missingHolidayYears.length === 0,
    };

    return ok(structured, [
      ...structured.members.map(
        (row) =>
          `${row.memberName}: ${row.minutesText}, ${row.vacationDays} vacation, ${row.sickDays} sick`,
      ),
      structured.acknowledged
        ? `Acknowledged by ${structured.acknowledged.byName}${structured.acknowledged.changedSinceAcknowledged ? "; changed since" : ""}.`
        : "Not acknowledged yet.",
    ]);
  },
});
