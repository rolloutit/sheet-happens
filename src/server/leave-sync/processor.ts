import { countLeaveWorkdays, type LeaveDayPartValue } from "@/src/lib/leave-days";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import type { LeaveSyncChannel } from "@/src/server/db/generated/enums";
import { getPublicHolidaysInRange } from "@/src/server/leave/holidays";
import { formatDateOnly, getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";

import { getLeaveSyncConfig, isWorkspaceEmail, type LeaveSyncConfig } from "./config";
import {
  buildOutOfOfficeEvent,
  buildSlackCancelledPost,
  buildSlackChangeNote,
  buildSlackPost,
  getCalendarEventId,
  type LeaveSnapshot,
  type SyncedLeave,
} from "./content";
import {
  deleteOutOfOfficeEvent,
  upsertOutOfOfficeEvent,
  type GoogleCalendarDeps,
} from "./google-calendar";
import { postSlackMessage, updateSlackMessage, type SlackDeps } from "./slack";

/**
 * Publishes recorded leave to the external channels: an out-of-office event in the member's own
 * Google Calendar and a post in the Slack #ooo channel.
 *
 * Runs inside the notification dispatcher's tick, so under its advisory lock, one instance at a
 * time. Each tick it marks the leaves whose audit rows (`leave.created`, `.updated`, `.deleted`)
 * fell into the dispatcher's window as pending, then reconciles the due rows: it reads the leave as
 * it is now, compares it with what the row says was last published, and makes only the call that
 * closes the gap. A leave that changed twice between ticks is published once, and a failed call is
 * retried with backoff instead of being lost. Every external write leaves an audit row.
 */

const LEAVE_AUDIT_ACTIONS = ["leave.created", "leave.updated", "leave.deleted"];
const RETRY_DELAYS_MS = [
  60_000,
  5 * 60_000,
  15 * 60_000,
  3_600_000,
  3 * 3_600_000,
  6 * 3_600_000,
  12 * 3_600_000,
  24 * 3_600_000,
];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length;
const BATCH_SIZE = 25;
/** Marks the one-off publication of the leave that existed before the calendar sync was enabled. */
const CALENDAR_BACKFILL_KEY = "leave_sync:google_calendar:backfill";

export type LeaveSyncDeps = {
  fetch?: typeof fetch;
};

export type LeaveSyncRunResult = {
  enqueued: number;
  processed: number;
  synced: number;
  skipped: number;
  retrying: number;
  failed: number;
};

const EMPTY_RESULT: LeaveSyncRunResult = {
  enqueued: 0,
  processed: 0,
  synced: 0,
  skipped: 0,
  retrying: 0,
  failed: 0,
};

/**
 * One dispatcher tick of the leave sync. Never throws: an outage of Google or Slack, or a bug
 * here, must not stop the notifications that run in the same tick.
 */
export async function syncLeavesToExternalChannels(input: {
  since: Date;
  now: Date;
  config?: LeaveSyncConfig;
  deps?: LeaveSyncDeps;
}): Promise<LeaveSyncRunResult> {
  const config = input.config ?? getLeaveSyncConfig();
  const channels = getEnabledChannels(config);
  if (channels.length === 0) return EMPTY_RESULT;

  try {
    const enqueued =
      (await enqueueChangedLeaves({ since: input.since, now: input.now, channels })) +
      (channels.includes("GOOGLE_CALENDAR") ? await backfillCalendarOnce(input.now) : 0);
    const processed = await processDueLeaveSyncs({
      now: input.now,
      config,
      channels,
      deps: input.deps,
    });
    return { ...processed, enqueued };
  } catch (error) {
    console.error("[leave-sync] Tick failed.", error);
    return EMPTY_RESULT;
  }
}

export function getEnabledChannels(config: LeaveSyncConfig): LeaveSyncChannel[] {
  return [
    ...(config.googleCalendar.state === "enabled" ? (["GOOGLE_CALENDAR"] as const) : []),
    ...(config.slack.state === "enabled" ? (["SLACK"] as const) : []),
  ];
}

/**
 * Marks every leave the window's audit rows touched as due. The dispatcher's window overlaps the
 * previous one by a minute, so a leave can be marked twice; reconciling it again is a no-op.
 *
 * Slack only learns about a leave from its `leave.created` row: a leave recorded before the
 * channel was connected has no post, and an edit must not suddenly announce it as new.
 */
export async function enqueueChangedLeaves(input: {
  since: Date;
  now: Date;
  channels: LeaveSyncChannel[];
}) {
  const events = await prisma.auditLog.findMany({
    where: {
      action: { in: LEAVE_AUDIT_ACTIONS },
      targetType: "leave",
      createdAt: { gte: input.since, lte: input.now },
    },
    orderBy: { createdAt: "asc" },
    take: 1_000,
    select: { action: true, targetId: true },
  });

  const createdLeaveIds = new Set(
    events.filter((event) => event.action === "leave.created").map((event) => event.targetId),
  );
  const leaveIds = [...new Set(events.map((event) => event.targetId))];
  const due = { status: "PENDING" as const, attemptCount: 0, nextAttemptAt: input.now };
  let count = 0;

  for (const leaveId of leaveIds) {
    for (const channel of input.channels) {
      if (channel === "SLACK" && !createdLeaveIds.has(leaveId)) {
        const marked = await prisma.leaveExternalSync.updateMany({
          where: { leaveId, channel },
          data: due,
        });
        count += marked.count;
        continue;
      }

      await prisma.leaveExternalSync.upsert({
        where: { leaveId_channel: { leaveId, channel } },
        create: { leaveId, channel, nextAttemptAt: input.now },
        update: due,
      });
      count += 1;
    }
  }

  return count;
}

/**
 * The first tick with the calendar sync enabled also publishes the live leave that has not ended
 * yet, so the calendars do not start out missing everything recorded before go-live. Slack gets no
 * such backfill: a burst of old announcements would flood the channel.
 */
async function backfillCalendarOnce(now: Date) {
  const done = await prisma.jobRun.findUnique({
    where: { idempotencyKey: CALENDAR_BACKFILL_KEY },
    select: { id: true },
  });
  if (done) return 0;

  // Yesterday in UTC is early enough for every member's own "today".
  const earliestEnd = new Date(`${formatDateOnly(now)}T00:00:00.000Z`);
  earliestEnd.setUTCDate(earliestEnd.getUTCDate() - 1);
  const leaves = await prisma.leave.findMany({
    where: { deletedAt: null, endDate: { gte: earliestEnd } },
    select: { id: true },
  });
  const created = await prisma.leaveExternalSync.createMany({
    data: leaves.map((leave) => ({
      leaveId: leave.id,
      channel: "GOOGLE_CALENDAR" as const,
      nextAttemptAt: now,
    })),
    skipDuplicates: true,
  });
  await prisma.jobRun.create({
    data: {
      jobName: "leave_sync_backfill",
      idempotencyKey: CALENDAR_BACKFILL_KEY,
      startedAt: now,
      finishedAt: now,
      status: "SUCCESS",
      metadata: { leaves: leaves.length, enqueued: created.count },
    },
  });
  return created.count;
}

type PublishedState = LeaveSnapshot & { removed: boolean };

type LoadedLeave = LeaveSnapshot & {
  id: string;
  removed: boolean;
  member: { email: string; displayName: string; timezone: string };
};

type SyncRow = {
  id: string;
  leaveId: string;
  channel: LeaveSyncChannel;
  externalId: string | null;
  externalTarget: string | null;
  published: unknown;
  attemptCount: number;
  lastAttemptAt: Date | null;
};

type Outcome =
  | { kind: "unchanged" }
  | { kind: "skipped"; reason: string }
  | {
      kind: "written";
      externalId: string;
      externalTarget: string;
      published: PublishedState;
      audit: { action: AuditedSyncAction; after: Prisma.InputJsonObject };
    };

type AuditedSyncAction =
  | "leave.calendar_created"
  | "leave.calendar_updated"
  | "leave.calendar_removed"
  | "leave.slack_posted"
  | "leave.slack_updated"
  | "leave.slack_cancelled";

export async function processDueLeaveSyncs(input: {
  now: Date;
  config: LeaveSyncConfig;
  channels: LeaveSyncChannel[];
  deps?: LeaveSyncDeps;
  limit?: number;
}) {
  const rows: SyncRow[] = await prisma.leaveExternalSync.findMany({
    where: {
      status: "PENDING",
      channel: { in: input.channels },
      nextAttemptAt: { lte: input.now },
    },
    orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
    take: input.limit ?? BATCH_SIZE,
    select: {
      id: true,
      leaveId: true,
      channel: true,
      externalId: true,
      externalTarget: true,
      published: true,
      attemptCount: true,
      lastAttemptAt: true,
    },
  });
  const result = { processed: rows.length, synced: 0, skipped: 0, retrying: 0, failed: 0 };
  if (rows.length === 0) return result;

  const leaves = await loadLeaves([...new Set(rows.map((row) => row.leaveId))]);
  const holidayDates = await loadHolidayDates([...leaves.values()]);

  for (const row of rows) {
    const leave = leaves.get(row.leaveId);
    try {
      const outcome: Outcome = !leave
        ? { kind: "skipped", reason: "The leave no longer exists." }
        : row.channel === "GOOGLE_CALENDAR"
          ? await syncCalendar(row, leave, input.config, input.deps)
          : await syncSlack(row, leave, input, holidayDates);
      await recordOutcome(row, outcome, input.now);
      if (outcome.kind === "skipped") result.skipped += 1;
      else result.synced += 1;
    } catch (error) {
      const failed = await recordFailure(row, error, input.now);
      if (failed) result.failed += 1;
      else result.retrying += 1;
    }
  }

  return result;
}

async function syncCalendar(
  row: SyncRow,
  leave: LoadedLeave,
  config: LeaveSyncConfig,
  deps: GoogleCalendarDeps = {},
): Promise<Outcome> {
  if (config.googleCalendar.state !== "enabled") return { kind: "unchanged" };
  const { serviceAccount, domains } = config.googleCalendar;
  const published = parsePublished(row.published);
  const calendarOwner = row.externalTarget ?? leave.member.email;
  const eventId = row.externalId ?? getCalendarEventId(leave.id);
  const snapshot = toSnapshot(leave);

  if (!isWorkspaceEmail(calendarOwner, domains)) {
    return { kind: "skipped", reason: `${calendarOwner} is outside the Workspace domains.` };
  }

  if (leave.removed) {
    if (published?.removed) return { kind: "unchanged" };
    // Never written and never tried: there is no event to take down.
    if (!published && !row.lastAttemptAt) return { kind: "unchanged" };
    await deleteOutOfOfficeEvent({ serviceAccount, calendarOwner, eventId }, deps);
    return written("leave.calendar_removed", {
      eventId,
      target: calendarOwner,
      snapshot,
      removed: true,
    });
  }

  if (published && !published.removed && sameSnapshot(published, snapshot)) {
    return { kind: "unchanged" };
  }

  const event = buildOutOfOfficeEvent(toSyncedLeave(leave, 0), config.locale);
  await upsertOutOfOfficeEvent(
    {
      serviceAccount,
      calendarOwner,
      eventId,
      event,
      leaveId: leave.id,
      // A row that was tried before may have written the event and lost the answer.
      exists: Boolean(published) || Boolean(row.lastAttemptAt),
    },
    deps,
  );
  return written(
    published && !published.removed ? "leave.calendar_updated" : "leave.calendar_created",
    { eventId, target: calendarOwner, snapshot, removed: false },
  );
}

async function syncSlack(
  row: SyncRow,
  leave: LoadedLeave,
  input: { now: Date; config: LeaveSyncConfig; deps?: SlackDeps },
  holidayDates: string[],
): Promise<Outcome> {
  if (input.config.slack.state !== "enabled") return { kind: "unchanged" };
  const { botToken } = input.config.slack;
  const { locale } = input.config;
  const channelId = row.externalTarget ?? input.config.slack.channelId;
  const published = parsePublished(row.published);
  const snapshot = toSnapshot(leave);
  const deps = input.deps ?? {};

  if (leave.removed) {
    if (!row.externalId || published?.removed) return { kind: "unchanged" };
    await updateSlackMessage(
      {
        botToken,
        channelId,
        ts: row.externalId,
        text: buildSlackCancelledPost(
          { ...snapshot, memberName: leave.member.displayName },
          locale,
        ),
      },
      deps,
    );
    return written("leave.slack_cancelled", {
      eventId: row.externalId,
      target: channelId,
      snapshot,
      removed: true,
    });
  }

  const workdays = countLeaveWorkdays({ ...snapshot, holidayDates }).workdays;
  const text = buildSlackPost(toSyncedLeave(leave, workdays), {
    locale,
    today: getTodayIsoInTimezone(leave.member.timezone, input.now),
  });

  if (!row.externalId) {
    const ts = await postSlackMessage({ botToken, channelId, text }, deps);
    return written("leave.slack_posted", {
      eventId: ts,
      target: channelId,
      snapshot,
      removed: false,
    });
  }

  if (published && !published.removed && sameSnapshot(published, snapshot)) {
    return { kind: "unchanged" };
  }

  await updateSlackMessage({ botToken, channelId, ts: row.externalId, text }, deps);
  if (published) {
    await postSlackMessage(
      {
        botToken,
        channelId,
        threadTs: row.externalId,
        text: buildSlackChangeNote(published, locale),
      },
      deps,
    );
  }
  return written("leave.slack_updated", {
    eventId: row.externalId,
    target: channelId,
    snapshot,
    removed: false,
  });
}

function written(
  action: AuditedSyncAction,
  input: { eventId: string; target: string; snapshot: LeaveSnapshot; removed: boolean },
): Outcome {
  const isCalendar = action.startsWith("leave.calendar_");
  return {
    kind: "written",
    externalId: input.eventId,
    externalTarget: input.target,
    published: { ...input.snapshot, removed: input.removed },
    audit: {
      action,
      after: {
        channel: isCalendar ? "google_calendar" : "slack",
        ...(isCalendar
          ? { calendarOwner: input.target, eventId: input.eventId }
          : { slackChannelId: input.target, messageTs: input.eventId }),
        ...input.snapshot,
      },
    },
  };
}

async function recordOutcome(row: SyncRow, outcome: Outcome, now: Date) {
  if (outcome.kind === "written") {
    await prisma.$transaction([
      prisma.leaveExternalSync.update({
        where: { id: row.id },
        data: {
          status: "SYNCED",
          externalId: outcome.externalId,
          externalTarget: outcome.externalTarget,
          published: outcome.published,
          lastAttemptAt: now,
          lastError: null,
          syncedAt: now,
        },
      }),
      prisma.auditLog.create({
        data: {
          actorMemberId: null,
          action: outcome.audit.action,
          targetType: "leave",
          targetId: row.leaveId,
          after: outcome.audit.after,
          createdAt: now,
        },
      }),
    ]);
    return;
  }

  await prisma.leaveExternalSync.update({
    where: { id: row.id },
    data:
      outcome.kind === "skipped"
        ? { status: "SKIPPED", lastAttemptAt: now, lastError: outcome.reason }
        : { status: "SYNCED", lastError: null, syncedAt: now },
  });
}

/** Schedules the next try, or gives up after the last one. Answers whether it gave up. */
async function recordFailure(row: SyncRow, error: unknown, now: Date) {
  const attempt = row.attemptCount + 1;
  const gaveUp = attempt >= MAX_ATTEMPTS;
  const message = error instanceof Error ? error.message : "Unknown leave sync error";
  console.error(`[leave-sync] ${row.channel} sync of leave ${row.leaveId} failed.`, error);
  await prisma.leaveExternalSync.update({
    where: { id: row.id },
    data: {
      status: gaveUp ? "FAILED" : "PENDING",
      attemptCount: attempt,
      lastAttemptAt: now,
      nextAttemptAt: new Date(now.getTime() + (RETRY_DELAYS_MS[attempt - 1] ?? 86_400_000)),
      lastError: message.slice(0, 2_000),
    },
  });
  return gaveUp;
}

async function loadLeaves(ids: string[]) {
  const leaves = await prisma.leave.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      startDate: true,
      endDate: true,
      dayPart: true,
      deletedAt: true,
      member: { select: { email: true, displayName: true, timezone: true } },
    },
  });
  return new Map<string, LoadedLeave>(
    leaves.map((leave) => [
      leave.id,
      {
        id: leave.id,
        startDate: formatDateOnly(leave.startDate),
        endDate: formatDateOnly(leave.endDate),
        dayPart: leave.dayPart as LeaveDayPartValue,
        removed: leave.deletedAt !== null,
        member: leave.member,
      },
    ]),
  );
}

/** The holidays a Slack post's workday count skips; a failed lookup only costs the count. */
async function loadHolidayDates(leaves: LoadedLeave[]) {
  if (leaves.length === 0) return [];
  const start = leaves.map((leave) => leave.startDate).sort()[0];
  const end = leaves
    .map((leave) => leave.endDate)
    .sort()
    .at(-1);
  if (!start || !end) return [];
  const holidays = await getPublicHolidaysInRange(start, end).catch(() => []);
  return holidays.map((holiday) => holiday.date);
}

function toSnapshot(leave: LeaveSnapshot): LeaveSnapshot {
  return { startDate: leave.startDate, endDate: leave.endDate, dayPart: leave.dayPart };
}

function toSyncedLeave(leave: LoadedLeave, workdays: number): SyncedLeave {
  return {
    ...toSnapshot(leave),
    id: leave.id,
    memberName: leave.member.displayName,
    timezone: leave.member.timezone,
    workdays,
  };
}

function sameSnapshot(a: LeaveSnapshot, b: LeaveSnapshot) {
  return a.startDate === b.startDate && a.endDate === b.endDate && a.dayPart === b.dayPart;
}

function parsePublished(value: unknown): PublishedState | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.startDate !== "string" ||
    typeof record.endDate !== "string" ||
    (record.dayPart !== "FULL" && record.dayPart !== "MORNING" && record.dayPart !== "AFTERNOON")
  ) {
    return null;
  }
  return {
    startDate: record.startDate,
    endDate: record.endDate,
    dayPart: record.dayPart,
    removed: record.removed === true,
  };
}
