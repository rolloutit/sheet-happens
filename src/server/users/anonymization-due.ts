import { prisma } from "@/src/server/db/client";
import {
  formatDateOnly,
  getTodayIsoInTimezone,
  parseDateOnly,
} from "@/src/server/time-tracking/dates";

/**
 * Archived members whose records no longer have to be kept, offered to the admins for
 * anonymization. Nothing here anonymizes anyone: the monthly digest and `/admin/people/inactive`
 * only list them. An individual erasure request before the period ends still goes through
 * `/admin/people`, which does not ask this list.
 */

/**
 * Full calendar years a member's records are kept after the year of the last one. Accepted by the
 * product owner, not yet confirmed by the accountant.
 */
export const RETENTION_YEARS = 8;

/**
 * Employment records from before this day have to be kept until years after retirement age
 * (Hungarian pension rules), so an employee who has any is never offered.
 */
export const PENSION_RECORDS_BEFORE = "2025-01-01";

/** The retention rules are Hungarian, so the year of an upload or an archiving is too. */
const RETENTION_TIMEZONE = "Europe/Budapest";

export type RetentionRecordKind =
  "hours" | "timesheet" | "payslip" | "invoice" | "leave" | "employment";

export type AnonymizationDueMember = {
  id: string;
  name: string;
  email: string;
  /** Null for a member with no record of any kind. */
  lastRecord: { date: string; kind: RetentionRecordKind } | null;
  archivedOn: string;
  /** The last day of the retention period; the member is listed from the next one. */
  retentionEndsOn: string;
  /** Set only while an admin's "do not ask for a year" is running. */
  snoozedUntil: string | null;
  snoozedByName: string | null;
};

/** Longest overdue first. `today` is the reader's calendar day. */
export async function listMembersDueForAnonymization(input: {
  today: string;
  memberId?: string;
}): Promise<AnonymizationDueMember[]> {
  const members = await prisma.member.findMany({
    where: {
      ...(input.memberId ? { id: input.memberId } : {}),
      deletedAt: { not: null },
      anonymizedAt: null,
    },
    select: {
      id: true,
      displayName: true,
      email: true,
      currentProfile: true,
      deletedAt: true,
      inactivitySnoozedUntil: true,
      inactivitySnoozedBy: { select: { displayName: true } },
      profilePeriods: {
        orderBy: { validFrom: "asc" },
        select: { profile: true, validFrom: true },
      },
    },
  });
  if (members.length === 0) return [];

  const ids = members.map(({ id }) => id);
  const [hours, timesheets, payslips, invoices, schedules, leaves] = await Promise.all([
    prisma.timeEntry.groupBy({
      by: ["memberId"],
      where: { memberId: { in: ids }, deletedAt: null },
      _min: { localDate: true },
      _max: { localDate: true },
    }),
    prisma.timesheet.groupBy({
      by: ["contractorMemberId"],
      where: { contractorMemberId: { in: ids } },
      _max: { periodEnd: true },
    }),
    prisma.payslip.groupBy({
      by: ["employeeMemberId"],
      where: { employeeMemberId: { in: ids } },
      _min: { periodStart: true },
      _max: { periodEnd: true },
    }),
    // Whoever uploaded it, the invoice belongs to the contractor of the timesheet.
    prisma.contractorInvoice.findMany({
      where: { status: { not: "DELETED" }, timesheet: { contractorMemberId: { in: ids } } },
      select: { createdAt: true, timesheet: { select: { contractorMemberId: true } } },
    }),
    prisma.employmentSchedule.groupBy({
      by: ["memberId"],
      where: { memberId: { in: ids } },
      _min: { validFrom: true },
      _max: { validTo: true },
      // Fewer ends than rows: one schedule was never closed.
      _count: { _all: true, validTo: true },
    }),
    prisma.leave.groupBy({
      by: ["memberId"],
      where: { memberId: { in: ids }, deletedAt: null },
      _min: { startDate: true },
      _max: { endDate: true },
    }),
  ]);

  const hoursOf = new Map(hours.map((row) => [row.memberId, row]));
  const timesheetOf = new Map(timesheets.map((row) => [row.contractorMemberId, row]));
  const payslipOf = new Map(payslips.map((row) => [row.employeeMemberId, row]));
  const scheduleOf = new Map(schedules.map((row) => [row.memberId, row]));
  const leaveOf = new Map(leaves.map((row) => [row.memberId, row]));
  const invoiceOf = new Map<string, string>();
  for (const { createdAt, timesheet } of invoices) {
    // The date printed on the invoice is not stored; the upload is never earlier.
    const uploadedOn = getTodayIsoInTimezone(RETENTION_TIMEZONE, createdAt);
    const latest = invoiceOf.get(timesheet.contractorMemberId);
    if (!latest || uploadedOn > latest) invoiceOf.set(timesheet.contractorMemberId, uploadedOn);
  }

  return members
    .flatMap((member) => {
      if (!member.deletedAt) return [];
      const { id } = member;
      const keptForPension = hasPensionRecords({
        currentProfile: member.currentProfile,
        periods: member.profilePeriods,
        employmentDates: [scheduleOf.get(id)?._min.validFrom, payslipOf.get(id)?._min.periodStart],
        activityDates: [hoursOf.get(id)?._min.localDate, leaveOf.get(id)?._min.startDate],
      });
      if (keptForPension) return [];

      const archivedOn = getTodayIsoInTimezone(RETENTION_TIMEZONE, member.deletedAt);
      // Attendance is built from the work schedule, so someone who logs no hours has records up to
      // its end. One left open says nothing about the end; archiving is the last day it can be.
      const schedule = scheduleOf.get(id);
      const employedUntil =
        schedule && schedule._count.validTo < schedule._count._all
          ? archivedOn
          : isoDay(schedule?._max.validTo);
      const lastRecord = latestRecord([
        { kind: "hours", date: isoDay(hoursOf.get(id)?._max.localDate) },
        { kind: "timesheet", date: isoDay(timesheetOf.get(id)?._max.periodEnd) },
        { kind: "payslip", date: isoDay(payslipOf.get(id)?._max.periodEnd) },
        { kind: "invoice", date: invoiceOf.get(id) ?? null },
        { kind: "leave", date: isoDay(leaveOf.get(id)?._max.endDate) },
        { kind: "employment", date: employedUntil },
      ]);
      const retentionEndsOn = retentionEnd(lastRecord?.date ?? archivedOn);
      if (input.today <= retentionEndsOn) return [];

      const snoozedUntil = isoDay(member.inactivitySnoozedUntil);
      const snoozed = snoozedUntil !== null && snoozedUntil > input.today;
      return [
        {
          id,
          name: member.displayName,
          email: member.email,
          lastRecord,
          archivedOn,
          retentionEndsOn,
          snoozedUntil: snoozed ? snoozedUntil : null,
          snoozedByName: snoozed ? (member.inactivitySnoozedBy?.displayName ?? null) : null,
        },
      ];
    })
    .sort(
      (a, b) => a.retentionEndsOn.localeCompare(b.retentionEndsOn) || a.name.localeCompare(b.name),
    );
}

/** 31 December, `RETENTION_YEARS` after the year of the given day. */
export function retentionEnd(date: string) {
  return `${Number(date.slice(0, 4)) + RETENTION_YEARS}-12-31`;
}

/**
 * Whether the app holds a trace of employment from before 2025. A work schedule and a payslip exist
 * only for employees. Hours and leave exist for contractors too, so they count only for someone who
 * was an employee then: inside an employee period, which itself starts before 2025, or before the
 * first period of a person who starts as an employee, as with hours imported from an older system.
 */
function hasPensionRecords(input: {
  currentProfile: "EMPLOYEE" | "CONTRACTOR";
  periods: { profile: "EMPLOYEE" | "CONTRACTOR"; validFrom: Date }[];
  employmentDates: (Date | null | undefined)[];
  activityDates: (Date | null | undefined)[];
}) {
  const limit = parseDateOnly(PENSION_RECORDS_BEFORE);
  const isBefore = (date: Date | null | undefined) => Boolean(date && date < limit);
  const firstProfile = input.periods[0]?.profile ?? input.currentProfile;

  return (
    input.periods.some(({ profile, validFrom }) => profile === "EMPLOYEE" && isBefore(validFrom)) ||
    input.employmentDates.some(isBefore) ||
    (firstProfile === "EMPLOYEE" && input.activityDates.some(isBefore))
  );
}

function latestRecord(records: { kind: RetentionRecordKind; date: string | null }[]) {
  let latest: AnonymizationDueMember["lastRecord"] = null;
  for (const { kind, date } of records) {
    if (date && (!latest || date > latest.date)) latest = { kind, date };
  }
  return latest;
}

function isoDay(date: Date | null | undefined) {
  return date ? formatDateOnly(date) : null;
}
