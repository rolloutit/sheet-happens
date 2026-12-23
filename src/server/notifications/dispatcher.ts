import { Client } from "pg";

import type { NotificationType } from "@/src/server/db/generated/enums";
import { databaseConnectionString, prisma } from "@/src/server/db/client";
import { formatDateOnly } from "@/src/server/time-tracking/dates";
import { getNotificationConfiguration, type NotificationRuleValue } from "./configuration";
import {
  enqueueNotification,
  processQueuedNotificationEmails,
  type NotificationRecipient,
} from "./delivery";
import { refreshStalePublicHolidays } from "@/src/server/leave/holidays";
import { syncLeavesToExternalChannels } from "@/src/server/leave-sync";
import { stopRunningTimersPastCutoff } from "@/src/server/time-tracking/time-entries";
import { getDateCutoff, getTimeLockStartsAt } from "@/src/server/time-tracking/time-lock";
import { purgeArchivedAccessData } from "@/src/server/users/access-data";
import {
  getInvoiceReminderOccurrence,
  getMonthEndLeaveReminderOccurrence,
  getWeekClosedOccurrence,
  getWeeklyReminderOccurrence,
  LEAVE_REMINDER_TIME,
} from "./schedule";
import { projectSickNoteReminders } from "./sick-note-reminders";
import { projectInactiveMemberDigest } from "./inactive-member-digest";
import {
  buildMissingRows,
  loadTrackedWeekStatus,
  missingProjects,
  type MemberWeekStatus,
} from "./week-status";

const JOB_NAME = "notification_dispatch";
const JOB_HEARTBEAT_KEY = `${JOB_NAME}:heartbeat`;
const CURSOR_OVERLAP_MS = 60_000;
const ADVISORY_LOCK_ID = "6001134311443833413";
/** The holiday cache is checked at most this often; the API is only called when a year is stale. */
const HOLIDAY_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
let lastHolidayRefreshAt = 0;

type RuleMap = Map<NotificationType, NotificationRuleValue>;

export async function runNotificationDispatcher(input: { now?: Date } = {}) {
  const now = input.now ?? new Date();
  return withDispatcherLock(() => runLockedNotificationDispatcher(now));
}

async function runLockedNotificationDispatcher(now: Date) {
  const previousRun = await prisma.jobRun.findUnique({
    where: { idempotencyKey: JOB_HEARTBEAT_KEY },
    select: { metadata: true },
  });
  const previousMetadata = asObject(previousRun?.metadata);
  const job = await prisma.jobRun.upsert({
    where: { idempotencyKey: JOB_HEARTBEAT_KEY },
    create: {
      jobName: JOB_NAME,
      idempotencyKey: JOB_HEARTBEAT_KEY,
      startedAt: now,
      status: "RUNNING",
    },
    update: {
      startedAt: now,
      finishedAt: null,
      status: "RUNNING",
      error: null,
    },
  });

  try {
    const [configuration, storedConfiguration] = await Promise.all([
      getNotificationConfiguration(),
      prisma.notificationConfiguration.findUnique({
        where: { id: "system" },
        select: { createdAt: true },
      }),
    ]);
    const previousCursor =
      typeof previousMetadata.cursor === "string" ? new Date(previousMetadata.cursor) : null;
    const since =
      previousCursor && !Number.isNaN(previousCursor.getTime())
        ? new Date(previousCursor.getTime() - CURSOR_OVERLAP_MS)
        : (storedConfiguration?.createdAt ?? now);
    const rules = new Map(configuration.rules.map((rule) => [rule.type, rule])) as RuleMap;

    // Timers still running past their week's deadline stop first, so the reminders and the
    // Tuesday summary below already count the hours they wrote.
    const stoppedTimerCount = await stopRunningTimersPastCutoff({ now });
    const [
      workflowCount,
      weeklyCount,
      weekClosedCount,
      invoiceCount,
      leaveCount,
      sickNoteCount,
      inactiveCount,
    ] = await Promise.all([
      projectWorkflowNotifications({ since, now, rules }),
      projectWeeklyReminders({ now, configuration, rules }),
      projectWeekClosedNotifications({ now, configuration, rules }),
      projectInvoiceReminders({ now, configuration, rules }),
      projectLeaveReminders({ now, configuration, rules }),
      projectSickNoteReminders({
        now,
        companyTimezone: configuration.companyTimezone,
        rule: rules.get("SICK_NOTE_REMINDER"),
      }),
      projectInactiveMemberDigest({
        now,
        companyTimezone: configuration.companyTimezone,
        rule: rules.get("INACTIVE_MEMBERS_DIGEST"),
      }),
    ]);
    const deliveries = await processQueuedNotificationEmails({ now });
    // Calendar events and Slack posts for recorded leave; never throws.
    const leaveSync = await syncLeavesToExternalChannels({ since, now });
    refreshHolidaysInBackground(now);
    // Does its work once a day, in the background: slow storage must not hold up notifications.
    void purgeArchivedAccessData({ now }).catch((error: unknown) => {
      console.error("[users] Purging archived members' access data failed.", error);
    });

    const result = {
      workflowCount,
      weeklyCount,
      weekClosedCount,
      invoiceCount,
      leaveCount,
      sickNoteCount,
      inactiveCount,
      stoppedTimerCount,
      deliveries,
      leaveSync,
    };
    await prisma.jobRun.update({
      where: { id: job.id },
      data: {
        status: "SUCCESS",
        finishedAt: new Date(),
        metadata: { cursor: now.toISOString(), ...result },
      },
    });
    return { status: "success" as const, ...result };
  } catch (error) {
    await prisma.jobRun.update({
      where: { id: job.id },
      data: {
        status: "FAILED",
        finishedAt: new Date(),
        error:
          error instanceof Error ? error.message.slice(0, 2_000) : "Unknown notification job error",
      },
    });
    throw error;
  }
}

async function withDispatcherLock<T>(work: () => Promise<T>) {
  const lockClient = new Client({ connectionString: databaseConnectionString });
  await lockClient.connect();
  let acquired = false;

  try {
    const result = await lockClient.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock($1::bigint) AS acquired",
      [ADVISORY_LOCK_ID],
    );
    acquired = result.rows[0]?.acquired === true;
    if (!acquired) {
      return { status: "skipped" as const, reason: "locked_by_other_instance" as const };
    }
    return await work();
  } finally {
    if (acquired) {
      await lockClient
        .query("SELECT pg_advisory_unlock($1::bigint)", [ADVISORY_LOCK_ID])
        .catch((error) => console.error("[notifications] Failed to release advisory lock.", error));
    }
    await lockClient
      .end()
      .catch((error) => console.error("[notifications] Failed to close lock connection.", error));
  }
}

/** Leave changes the employee made themself are not news to them; only someone else's are. */
const selfActorSkippedTypes = new Set<NotificationType>([
  "LEAVE_RECORDED_BY_ADMIN",
  "LEAVE_CHANGED_BY_ADMIN",
]);

/** Audit actions that notify the member they are about, and where the notification links. */
const auditNotificationTypes = {
  "payslip.uploaded": "PAYSLIP_AVAILABLE",
  "payslip.replaced": "PAYSLIP_AVAILABLE",
  "time_entry.admin_updated": "TIME_ENTRY_ADMIN_MODIFIED",
  "time_entry.admin_deleted": "TIME_ENTRY_ADMIN_MODIFIED",
  "leave.created": "LEAVE_RECORDED_BY_ADMIN",
  "leave.updated": "LEAVE_CHANGED_BY_ADMIN",
  "leave.deleted": "LEAVE_CHANGED_BY_ADMIN",
  "time.reopened": "TIME_REOPENED",
} as const satisfies Record<string, NotificationType>;

const auditNotificationUrls = {
  PAYSLIP_AVAILABLE: "/payslips",
  TIME_ENTRY_ADMIN_MODIFIED: "/time",
  LEAVE_RECORDED_BY_ADMIN: "/leave?view=list",
  LEAVE_CHANGED_BY_ADMIN: "/leave?view=list",
  TIME_REOPENED: "/time",
} as const satisfies Record<
  (typeof auditNotificationTypes)[keyof typeof auditNotificationTypes],
  string
>;

async function projectWorkflowNotifications(input: { since: Date; now: Date; rules: RuleMap }) {
  const [events, auditEvents, admins] = await Promise.all([
    prisma.timesheetEvent.findMany({
      where: { createdAt: { gte: input.since, lte: input.now } },
      orderBy: { createdAt: "asc" },
      take: 1_000,
      include: {
        timesheet: {
          select: {
            id: true,
            periodStart: true,
            contractor: { select: { id: true, email: true, locale: true, displayName: true } },
          },
        },
      },
    }),
    prisma.auditLog.findMany({
      where: {
        createdAt: { gte: input.since, lte: input.now },
        action: { in: Object.keys(auditNotificationTypes) },
      },
      orderBy: { createdAt: "asc" },
      take: 1_000,
    }),
    getActiveAdmins(),
  ]);
  let count = 0;

  for (const event of events) {
    const mapping = mapTimesheetEvent(event.eventType);
    if (!mapping) continue;
    const recipients =
      mapping.audience === "admins" ? admins : [toRecipient(event.timesheet.contractor)];
    const rule = input.rules.get(mapping.type);
    if (!rule || (!rule.emailEnabled && !rule.inAppEnabled)) continue;

    for (const recipient of recipients) {
      await enqueueNotification({
        recipient,
        type: mapping.type,
        idempotencyKey: `timesheet-event:${event.id}:${recipient.memberId}`,
        actionUrl:
          mapping.audience === "admins"
            ? `/admin/timesheets/${event.timesheet.id}`
            : `/timesheets?month=${formatDateOnly(event.timesheet.periodStart).slice(0, 7)}`,
        metadata: {
          ...asObject(event.metadata),
          periodStart: formatDateOnly(event.timesheet.periodStart),
          memberName: event.timesheet.contractor.displayName,
          reason: event.reason,
        },
        emailEnabled: rule.emailEnabled,
        inAppEnabled: rule.inAppEnabled,
        createdAt: event.createdAt,
      });
      count += 1;
    }
  }

  for (const event of auditEvents) {
    const data = { ...asObject(event.before), ...asObject(event.after) };
    const type = auditNotificationTypes[event.action as keyof typeof auditNotificationTypes];
    const memberId = text(data.employeeMemberId) || text(data.memberId);
    if (event.action === "leave.created" || event.action === "leave.updated") {
      count += await notifyHolidaysUnavailable({ event, data, admins, rules: input.rules });
    }
    if (!type || !memberId) continue;
    if (type === "TIME_REOPENED") {
      count += await notifyTimeReopened({ event, data, memberId, admins, rules: input.rules });
      continue;
    }
    if (selfActorSkippedTypes.has(type) && event.actorMemberId === memberId) continue;
    const member = await prisma.member.findUnique({
      where: { id: memberId },
      select: { id: true, email: true, locale: true },
    });
    const rule = input.rules.get(type);
    if (!member || !rule || (!rule.emailEnabled && !rule.inAppEnabled)) continue;

    await enqueueNotification({
      recipient: toRecipient(member),
      type,
      idempotencyKey: `audit-event:${event.id}:${member.id}`,
      actionUrl: auditNotificationUrls[type],
      metadata: {
        ...data,
        reason: text(data.adminModificationReason),
        ...(type === "LEAVE_CHANGED_BY_ADMIN"
          ? { change: event.action === "leave.deleted" ? "deleted" : "updated" }
          : {}),
      },
      emailEnabled: rule.emailEnabled,
      inAppEnabled: rule.inAppEnabled,
      createdAt: event.createdAt,
    });
    count += 1;
  }

  return count;
}

/**
 * A leave whose allowance could not be checked because a year's holidays are missing tells every
 * active admin, once per year: the idempotency key is the year, not the audit row, so the next
 * leave of the same year finds the notification already queued.
 */
async function notifyHolidaysUnavailable(input: {
  event: { createdAt: Date };
  data: Record<string, unknown>;
  admins: NotificationRecipient[];
  rules: RuleMap;
}) {
  const unchecked = Array.isArray(input.data.allowanceUnchecked)
    ? input.data.allowanceUnchecked.map(asObject)
    : [];
  const years = [
    ...new Set(
      unchecked
        .filter((item) => item.reason === "holidays" && typeof item.year === "number")
        .map((item) => item.year as number),
    ),
  ];
  const rule = input.rules.get("LEAVE_HOLIDAYS_UNAVAILABLE");
  if (years.length === 0 || !rule || (!rule.emailEnabled && !rule.inAppEnabled)) return 0;

  let count = 0;
  for (const year of years) {
    for (const admin of input.admins) {
      await enqueueNotification({
        recipient: admin,
        type: "LEAVE_HOLIDAYS_UNAVAILABLE",
        idempotencyKey: `leave-holidays-unavailable:${year}:${admin.memberId}`,
        actionUrl: "/admin/leave",
        metadata: { year },
        emailEnabled: rule.emailEnabled,
        inAppEnabled: rule.inAppEnabled,
        createdAt: input.event.createdAt,
      });
      count += 1;
    }
  }
  return count;
}

/**
 * A reopening concerns the member it opened and every admin: the member so they know they can log,
 * the admins so nobody reopens time unseen. Each recipient gets one notification per reopening.
 */
async function notifyTimeReopened(input: {
  event: { id: string; actorMemberId: string | null; createdAt: Date };
  data: Record<string, unknown>;
  memberId: string;
  admins: NotificationRecipient[];
  rules: RuleMap;
}) {
  const rule = input.rules.get("TIME_REOPENED");
  if (!rule || (!rule.emailEnabled && !rule.inAppEnabled)) return 0;

  const [member, actor] = await Promise.all([
    prisma.member.findUnique({
      where: { id: input.memberId },
      select: { id: true, email: true, locale: true, displayName: true },
    }),
    input.event.actorMemberId
      ? prisma.member.findUnique({
          where: { id: input.event.actorMemberId },
          select: { displayName: true },
        })
      : null,
  ]);
  if (!member) return 0;

  const recipients = new Map<string, NotificationRecipient>([
    [member.id, toRecipient(member)],
    ...input.admins.map((admin) => [admin.memberId, admin] as const),
  ]);
  const fromDate = text(input.data.fromDate);
  for (const recipient of recipients.values()) {
    await enqueueNotification({
      recipient,
      type: "TIME_REOPENED",
      idempotencyKey: `audit-event:${input.event.id}:${recipient.memberId}`,
      actionUrl: recipient.memberId === member.id ? `/time?week=${fromDate}` : "/admin/people",
      metadata: {
        ...input.data,
        memberName: member.displayName,
        openedByName: actor?.displayName ?? "",
      },
      emailEnabled: rule.emailEnabled,
      inAppEnabled: rule.inAppEnabled,
      createdAt: input.event.createdAt,
    });
  }
  return recipients.size;
}

/**
 * The Friday and Monday reminders (the old Friday afternoon one before the new rhythm starts).
 * Every member with a tracked assignment hears about the week, with their hours per project so far;
 * a week covered by leave and public holidays is skipped. The old reminder still goes only to
 * members with an empty project, as it always has.
 */
async function projectWeeklyReminders(input: {
  now: Date;
  configuration: Awaited<ReturnType<typeof getNotificationConfiguration>>;
  rules: RuleMap;
}) {
  const rule = input.rules.get("WEEKLY_HOURS_REMINDER");
  if (!rule || (!rule.emailEnabled && !rule.inAppEnabled)) return 0;
  const occurrence = getWeeklyReminderOccurrence({
    now: input.now,
    companyTimezone: input.configuration.companyTimezone,
    lockConfigured: getTimeLockStartsAt() !== null,
  });
  if (!occurrence) return 0;

  const statuses = await loadTrackedWeekStatus({
    weekStart: occurrence.weekStart,
    weekEnd: occurrence.weekEnd,
    now: input.now,
  });
  const closesAt = getDateCutoff(occurrence.weekStart);
  let count = 0;

  for (const status of statuses) {
    if (status.leaveCovered) continue;
    const missing = missingProjects(status);
    if (occurrence.kind === "legacy" && missing.length === 0) continue;

    await enqueueNotification({
      recipient: statusRecipient(status),
      type: "WEEKLY_HOURS_REMINDER",
      idempotencyKey: `${occurrence.key}:${status.memberId}`,
      actionUrl: `/time?week=${formatDateOnly(occurrence.weekStart)}`,
      metadata: {
        kind: occurrence.kind,
        weekStart: formatDateOnly(occurrence.weekStart),
        weekEnd: formatDateOnly(occurrence.weekEnd),
        closesAt: closesAt?.toISOString() ?? null,
        projectNames: missing.map((project) => project.projectName),
        lockExempt: status.lockExempt,
        ...hoursMetadata(status),
      },
      emailEnabled: rule.emailEnabled,
      inAppEnabled: rule.inAppEnabled,
      createdAt: input.now,
    });
    count += 1;
  }

  return count;
}

/**
 * Tuesday 09:00, after a week closed at midnight: every member with a tracked assignment gets the
 * week's hours per project (empty weeks too), with the support address in the body and as the
 * email's Reply-To; every admin gets the list of who left a project empty, when anyone did.
 */
async function projectWeekClosedNotifications(input: {
  now: Date;
  configuration: Awaited<ReturnType<typeof getNotificationConfiguration>>;
  rules: RuleMap;
}) {
  const summaryRule = input.rules.get("WEEK_CLOSED_SUMMARY");
  const digestRule = input.rules.get("CLOSED_WEEK_MISSING_DIGEST");
  const summaryOn = Boolean(summaryRule && (summaryRule.emailEnabled || summaryRule.inAppEnabled));
  const digestOn = Boolean(digestRule && (digestRule.emailEnabled || digestRule.inAppEnabled));
  if (!summaryOn && !digestOn) return 0;

  const occurrence = getWeekClosedOccurrence({
    now: input.now,
    lockStartsAt: getTimeLockStartsAt(),
  });
  if (!occurrence) return 0;

  const statuses = await loadTrackedWeekStatus({
    weekStart: occurrence.weekStart,
    weekEnd: occurrence.weekEnd,
    now: input.now,
  });
  const weekStart = formatDateOnly(occurrence.weekStart);
  const weekEnd = formatDateOnly(occurrence.weekEnd);
  let count = 0;

  if (summaryRule && summaryOn) {
    const supportEmail = input.configuration.supportEmail;
    for (const status of statuses) {
      if (status.leaveCovered) continue;
      await enqueueNotification({
        recipient: statusRecipient(status),
        type: "WEEK_CLOSED_SUMMARY",
        idempotencyKey: `${occurrence.key}:summary:${status.memberId}`,
        actionUrl: `/time?week=${weekStart}`,
        metadata: {
          weekStart,
          weekEnd,
          supportEmail,
          replyTo: supportEmail,
          lockExempt: status.lockExempt,
          ...hoursMetadata(status),
        },
        emailEnabled: summaryRule.emailEnabled,
        inAppEnabled: summaryRule.inAppEnabled,
        createdAt: input.now,
      });
      count += 1;
    }
  }

  const rows = buildMissingRows(statuses);
  if (digestRule && digestOn && rows.length > 0) {
    const admins = await getActiveAdmins();
    for (const admin of admins) {
      await enqueueNotification({
        recipient: admin,
        type: "CLOSED_WEEK_MISSING_DIGEST",
        idempotencyKey: `${occurrence.key}:digest:${admin.memberId}`,
        actionUrl: "/dashboard",
        metadata: {
          weekStart,
          weekEnd,
          rows: rows.map((row) => ({ memberName: row.memberName, projectNames: row.projectNames })),
        },
        emailEnabled: digestRule.emailEnabled,
        inAppEnabled: digestRule.inAppEnabled,
        createdAt: input.now,
      });
      count += 1;
    }
  }

  return count;
}

function hoursMetadata(status: MemberWeekStatus) {
  return {
    projects: status.projects.map((project) => ({
      name: project.projectName,
      minutes: project.minutes,
    })),
    totalMinutes: status.projects.reduce((sum, project) => sum + project.minutes, 0),
  };
}

function statusRecipient(status: MemberWeekStatus): NotificationRecipient {
  return { memberId: status.memberId, email: status.email, locale: status.locale };
}

/**
 * Every active employee, every month, whatever they recorded: the reminder asks them to check,
 * and an employee with nothing to record is exactly who might have forgotten.
 */
async function projectLeaveReminders(input: {
  now: Date;
  configuration: Awaited<ReturnType<typeof getNotificationConfiguration>>;
  rules: RuleMap;
}) {
  const rule = input.rules.get("LEAVE_MONTH_END_REMINDER");
  if (!rule || (!rule.emailEnabled && !rule.inAppEnabled)) return 0;
  const occurrence = getMonthEndLeaveReminderOccurrence({
    now: input.now,
    timezone: input.configuration.companyTimezone,
    time: LEAVE_REMINDER_TIME,
  });
  if (!occurrence) return 0;

  const employees = await prisma.member.findMany({
    where: { currentProfile: "EMPLOYEE", status: "ACTIVE", deletedAt: null },
    select: { id: true, email: true, locale: true },
  });

  for (const employee of employees) {
    await enqueueNotification({
      recipient: toRecipient(employee),
      type: "LEAVE_MONTH_END_REMINDER",
      idempotencyKey: `${occurrence.key}:${employee.id}`,
      actionUrl: "/leave",
      metadata: { periodStart: `${occurrence.month}-01` },
      emailEnabled: rule.emailEnabled,
      inAppEnabled: rule.inAppEnabled,
      createdAt: input.now,
    });
  }

  return employees.length;
}

/** Fire and forget: a slow or failing holiday API must never hold up notification delivery. */
function refreshHolidaysInBackground(now: Date) {
  if (now.getTime() - lastHolidayRefreshAt < HOLIDAY_REFRESH_INTERVAL_MS) return;
  lastHolidayRefreshAt = now.getTime();
  void refreshStalePublicHolidays({ now }).catch((error: unknown) => {
    console.error("[holidays] Background refresh failed.", error);
  });
}

async function projectInvoiceReminders(input: {
  now: Date;
  configuration: Awaited<ReturnType<typeof getNotificationConfiguration>>;
  rules: RuleMap;
}) {
  const rule = input.rules.get("MONTHLY_INVOICE_REMINDER");
  if (!rule || (!rule.emailEnabled && !rule.inAppEnabled)) return 0;
  const cutoff = new Date(
    input.now.getTime() - input.configuration.invoiceInitialDelayHours * 3_600_000,
  );
  const timesheets = await prisma.timesheet.findMany({
    where: {
      status: "APPROVED",
      approvedAt: { not: null, lte: cutoff },
      contractor: { status: "ACTIVE", deletedAt: null },
    },
    select: {
      id: true,
      periodStart: true,
      approvedAt: true,
      contractor: { select: { id: true, email: true, locale: true } },
    },
  });
  let count = 0;
  for (const timesheet of timesheets) {
    if (!timesheet.approvedAt) continue;
    const occurrence = getInvoiceReminderOccurrence({
      now: input.now,
      approvedAt: timesheet.approvedAt,
      initialDelayHours: input.configuration.invoiceInitialDelayHours,
      repeatIntervalHours: input.configuration.invoiceRepeatIntervalHours,
    });
    if (occurrence === null) continue;
    await enqueueNotification({
      recipient: toRecipient(timesheet.contractor),
      type: "MONTHLY_INVOICE_REMINDER",
      idempotencyKey: `invoice-reminder:${timesheet.id}:${timesheet.approvedAt.toISOString()}:${occurrence}`,
      actionUrl: `/timesheets?month=${formatDateOnly(timesheet.periodStart).slice(0, 7)}`,
      metadata: {
        timesheetId: timesheet.id,
        periodStart: formatDateOnly(timesheet.periodStart),
        approvedAt: timesheet.approvedAt.toISOString(),
        occurrence,
      },
      emailEnabled: rule.emailEnabled,
      inAppEnabled: rule.inAppEnabled,
      createdAt: input.now,
    });
    count += 1;
  }
  return count;
}

function mapTimesheetEvent(
  eventType: string,
): { type: NotificationType; audience: "admins" | "contractor" } | null {
  if (["SUBMITTED", "RESUBMITTED", "CORRECTED_REVISION_SUBMITTED"].includes(eventType)) {
    return { type: "TIMESHEET_SUBMITTED", audience: "admins" };
  }
  if (eventType === "APPROVED") return { type: "TIMESHEET_APPROVED", audience: "contractor" };
  if (eventType === "REJECTED") return { type: "TIMESHEET_REJECTED", audience: "contractor" };
  if (["INVOICE_UPLOADED", "CANCELLATION_INVOICE_UPLOADED"].includes(eventType)) {
    return { type: "INVOICE_UPLOADED", audience: "admins" };
  }
  if (eventType === "INVOICE_REJECTED") return { type: "INVOICE_REJECTED", audience: "contractor" };
  if (eventType === "INVOICE_ACCEPTED") return { type: "INVOICE_ACCEPTED", audience: "contractor" };
  if (eventType === "PAID") return { type: "TIMESHEET_PAID", audience: "contractor" };
  return null;
}

async function getActiveAdmins(): Promise<NotificationRecipient[]> {
  const admins = await prisma.member.findMany({
    where: { role: "ADMIN", status: "ACTIVE", deletedAt: null },
    select: { id: true, email: true, locale: true },
  });
  return admins.map(toRecipient);
}

function toRecipient(member: { id: string; email: string; locale: string }): NotificationRecipient {
  return { memberId: member.id, email: member.email, locale: member.locale };
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}
