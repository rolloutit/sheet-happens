import { isWeekendDateValue } from "@/src/lib/leave-days";
import { prisma } from "@/src/server/db/client";
import { listTransferredDays } from "@/src/server/leave/transferred-workdays";
import {
  formatDateOnly,
  getTodayIsoInTimezone,
  parseDateOnly,
} from "@/src/server/time-tracking/dates";
import { listMembersDueForAnonymization } from "@/src/server/users/anonymization-due";
import { listInactiveMembers } from "@/src/server/users/inactive-members";
import type { NotificationRuleValue } from "./configuration";
import { enqueueNotification } from "./delivery";
import { getInactiveDigestOccurrence, INACTIVE_DIGEST_TIME } from "./schedule";

const JOB_NAME = "inactive_members_digest";

/** Lines each block of one digest carries; the page it links to lists everyone. */
export const INACTIVE_DIGEST_ROWS = 25;

/**
 * Once a month, one notification to every active admin about the members with no sign of life for a
 * year (`listInactiveMembers`), and about the archived members whose retention period is over
 * (`listMembersDueForAnonymization`), except those an admin snoozed. Nobody on either list: nothing
 * is sent.
 *
 * The month is marked as done in `job_runs`, so the dispatcher, which runs every few seconds,
 * evaluates the members once and a person who drops onto the list later that day waits a month.
 */
export async function projectInactiveMemberDigest(input: {
  now: Date;
  companyTimezone: string;
  rule: NotificationRuleValue | undefined;
}) {
  const { rule, now, companyTimezone } = input;
  if (!rule || (!rule.emailEnabled && !rule.inAppEnabled)) return 0;

  // The first workday is at most a few days into the month, even over New Year.
  const today = getTodayIsoInTimezone(companyTimezone, now);
  if (Number(today.slice(8)) > 10) return 0;

  const [holidays, transferredDays] = await Promise.all([
    prisma.publicHoliday.findMany({
      where: { date: { gte: parseDateOnly(`${today.slice(0, 7)}-01`), lte: parseDateOnly(today) } },
      select: { date: true },
    }),
    listTransferredDays(),
  ]);
  const daysOff = new Set([
    ...holidays.map(({ date }) => formatDateOnly(date)),
    ...transferredDays.map(({ restDate }) => restDate),
  ]);
  const workedWeekends = new Set(transferredDays.map(({ workedDate }) => workedDate));
  const occurrence = getInactiveDigestOccurrence({
    now,
    timezone: companyTimezone,
    time: INACTIVE_DIGEST_TIME,
    isWorkday: (date) =>
      workedWeekends.has(date) || (!isWeekendDateValue(date) && !daysOff.has(date)),
  });
  if (!occurrence) return 0;

  const done = await prisma.jobRun.findUnique({
    where: { idempotencyKey: occurrence.key },
    select: { id: true },
  });
  if (done) return 0;

  const [inactive, dueMembers] = await Promise.all([
    listInactiveMembers({ today }),
    listMembersDueForAnonymization({ today }),
  ]);
  const members = inactive.filter((member) => !member.snoozedUntil);
  const due = dueMembers.filter((member) => !member.snoozedUntil);
  const admins =
    members.length + due.length === 0
      ? []
      : await prisma.member.findMany({
          where: { role: "ADMIN", status: "ACTIVE", deletedAt: null },
          select: { id: true, email: true, locale: true },
        });
  const rows = members.slice(0, INACTIVE_DIGEST_ROWS).map((member) => ({
    memberId: member.id,
    memberName: member.name,
    lastEntryDate: member.lastEntryDate,
    projectName: member.lastProjectName,
    addedOn: member.addedOn,
    months: member.months,
    openSchedule: member.openSchedule,
    openTimesheets: member.openTimesheets > 0,
  }));
  const anonymizable = {
    total: due.length,
    rows: due.slice(0, INACTIVE_DIGEST_ROWS).map((member) => ({
      memberId: member.id,
      memberName: member.name,
      lastRecordDate: member.lastRecord?.date ?? null,
      archivedOn: member.archivedOn,
      retentionEndsOn: member.retentionEndsOn,
    })),
  };

  for (const admin of admins) {
    await enqueueNotification({
      recipient: { memberId: admin.id, email: admin.email, locale: admin.locale },
      type: "INACTIVE_MEMBERS_DIGEST",
      idempotencyKey: `${occurrence.key}:${admin.id}`,
      actionUrl: "/admin/people/inactive",
      metadata: { total: members.length, rows, anonymizable },
      emailEnabled: rule.emailEnabled,
      inAppEnabled: rule.inAppEnabled,
      createdAt: now,
    });
  }

  await prisma.jobRun.create({
    data: {
      jobName: JOB_NAME,
      idempotencyKey: occurrence.key,
      startedAt: now,
      finishedAt: new Date(),
      status: "SUCCESS",
      metadata: {
        members: members.length,
        anonymizable: due.length,
        admins: admins.length,
      },
    },
  });
  return admins.length;
}
