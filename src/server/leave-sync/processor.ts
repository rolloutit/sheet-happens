import { createHash } from "node:crypto";

import { countLeaveWorkdays, type LeaveDayPartValue } from "@/src/lib/leave-days";
import type { SchedulePeriod } from "@/src/lib/work-schedules";
import { listSchedulePeriods } from "@/src/server/attendance/schedules";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import type { LeaveSyncChannel } from "@/src/server/db/generated/enums";
import { getPublicHolidaysInRange } from "@/src/server/leave/holidays";
import { formatDateOnly, getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";

import { isWorkspaceEmail, type LeaveSyncConfig } from "./config";
import { resolveLeaveSyncConfig } from "./settings";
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
  isUnknownCalendarUser,
  upsertOutOfOfficeEvent,
  type GoogleCalendarDeps,
} from "./google-calendar";
import {
  findSlackMessage,
  postSlackMessage,
  SlackError,
  updateSlackMessage,
  type SlackDeps,
  type SlackMessageMarker,
} from "./slack";

/**
 * Publishes recorded leave to the external channels: an out-of-office event in the member's own
 * Google Calendar and a post in the Slack #ooo channel.
 *
 * Runs inside the notification dispatcher's tick, so under its advisory lock, one instance at a
 * time. Each tick it marks the leaves whose audit rows (`leave.created`, `.updated`, `.deleted`)
 * arrived since the channel's own cursor as pending, then reconciles the due rows: it reads the
 * leave as it is now, compares it with what the row says was last published, and makes only the
 * call that closes the gap. A leave that changed twice between ticks is published once, and a
 * failed call is retried with backoff instead of being lost. Every external write leaves an audit
 * row.
 *
 * The cursors are the sync's own, not the dispatcher's: they move only once the audit rows up to
 * them have been turned into due rows, so a failed tick or a channel that was off for a while
 * picks up where it stopped instead of skipping what happened meanwhile.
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
/** A row that gave up is still tried once a day, so a fixed setup heals it without anyone acting. */
const FAILED_RETRY_DELAY_MS = 24 * 3_600_000;
const BATCH_SIZE = 25;
/**
 * How long one tick may spend on external calls. Each call can take up to its 10 s timeout, and the
 * tick holds the dispatcher's lock: without a budget an outage would stall the notifications.
 */
const TICK_BUDGET_MS = 30_000;
const AUDIT_PAGE_SIZE = 1_000;
/** Matches the dispatcher's overlap: an audit row committed late still lands in a window. */
const CURSOR_OVERLAP_MS = 60_000;
/** A channel switched back on after a long pause replays at most this much history. */
const MAX_REPLAY_MS = 14 * 86_400_000;
/** Marks the one-off publication of the leave that existed before the calendar sync was enabled. */
const CALENDAR_BACKFILL_KEY = "leave_sync:google_calendar:backfill";
/** Holds each channel's cursor and the fingerprint of the configuration it last ran with. */
const SYNC_STATE_KEY = "leave_sync:state";
/** Earlier than its last attempt by this much is where a retry looks for a post it may have made. */
const SLACK_LOOKBACK_MS = 5 * 60_000;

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
 *
 * `since` is the dispatcher's window start. It is used only for a channel that has no cursor of
 * its own yet, i.e. on the first tick after it was configured.
 */
export async function syncLeavesToExternalChannels(input: {
  since: Date;
  now: Date;
  config?: LeaveSyncConfig;
  deps?: LeaveSyncDeps;
}): Promise<LeaveSyncRunResult> {
  let config: LeaveSyncConfig;
  try {
    config = input.config ?? (await resolveLeaveSyncConfig());
  } catch (error) {
    console.error(
      "[leave-sync] Could not read the leave sync settings; skipping this tick.",
      error,
    );
    return EMPTY_RESULT;
  }
  const channels = getEnabledChannels(config);
  if (channels.length === 0) return EMPTY_RESULT;

  let enqueued = 0;
  try {
    enqueued = await enqueueSinceCursors({ ...input, config, channels });
  } catch (error) {
    // The cursors stay where they were, so the next tick reads the same audit rows again.
    console.error("[leave-sync] Enqueueing failed; the next tick retries it.", error);
  }

  try {
    const processed = await processDueLeaveSyncs({
      now: input.now,
      config,
      channels,
      deps: input.deps,
    });
    return { ...processed, enqueued };
  } catch (error) {
    console.error("[leave-sync] Tick failed.", error);
    return { ...EMPTY_RESULT, enqueued };
  }
}

type SyncState = {
  cursors: Partial<Record<LeaveSyncChannel, string>>;
  fingerprints: Partial<Record<LeaveSyncChannel, string>>;
  /**
   * Audit rows already enqueued that the next window's overlap will read again, with their time.
   * Without them, every tick inside the overlap marked the leave due again and reset its attempt
   * count, so a failing call was retried several times in its first minute instead of backing off.
   */
  seen: Partial<Record<LeaveSyncChannel, SeenEvent[]>>;
};

type SeenEvent = { id: string; at: string };

async function enqueueSinceCursors(input: {
  since: Date;
  now: Date;
  config: LeaveSyncConfig;
  channels: LeaveSyncChannel[];
}) {
  const state = await loadSyncState();
  let enqueued = await requeueFailedAfterConfigChange(
    state,
    input.config,
    input.channels,
    input.now,
  );

  for (const channel of input.channels) {
    const seen = new Map((state.seen[channel] ?? []).map((event) => [event.id, event.at]));
    enqueued += await enqueueChangedLeaves({
      since: windowStart(state.cursors[channel], input.since, input.now),
      now: input.now,
      channels: [channel],
      seen,
    });
    state.cursors[channel] = input.now.toISOString();
    // Only what the next window can read again is worth keeping.
    const overlapStart = input.now.getTime() - CURSOR_OVERLAP_MS;
    state.seen[channel] = [...seen]
      .filter(([, at]) => new Date(at).getTime() >= overlapStart)
      .map(([id, at]) => ({ id, at }));
  }
  if (input.channels.includes("GOOGLE_CALENDAR")) enqueued += await backfillCalendarOnce(input.now);

  // Written last: a failure above leaves every cursor where it was.
  await prisma.jobRun.upsert({
    where: { idempotencyKey: SYNC_STATE_KEY },
    create: {
      jobName: "leave_sync_state",
      idempotencyKey: SYNC_STATE_KEY,
      startedAt: input.now,
      finishedAt: input.now,
      status: "SUCCESS",
      metadata: state,
    },
    update: { finishedAt: input.now, metadata: state },
  });
  return enqueued;
}

async function loadSyncState(): Promise<SyncState> {
  const row = await prisma.jobRun.findUnique({
    where: { idempotencyKey: SYNC_STATE_KEY },
    select: { metadata: true },
  });
  const metadata = (row?.metadata ?? {}) as Partial<SyncState>;
  return {
    cursors: { ...(isRecord(metadata.cursors) ? metadata.cursors : {}) },
    fingerprints: { ...(isRecord(metadata.fingerprints) ? metadata.fingerprints : {}) },
    seen: { ...(isRecord(metadata.seen) ? metadata.seen : {}) },
  };
}

/** From a minute before the channel's cursor, but never more than the replay cap back. */
export function windowStart(cursor: string | undefined, fallback: Date, now: Date) {
  const parsed = cursor ? new Date(cursor) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return fallback;
  return new Date(Math.max(parsed.getTime() - CURSOR_OVERLAP_MS, now.getTime() - MAX_REPLAY_MS));
}

/**
 * Rows that gave up usually failed for a reason in the setup: a delegation not granted yet, a bot
 * not in the channel, a revoked token. When the channel's configuration changes, they get a fresh
 * set of attempts at once instead of waiting for their daily retry.
 */
async function requeueFailedAfterConfigChange(
  state: SyncState,
  config: LeaveSyncConfig,
  channels: LeaveSyncChannel[],
  now: Date,
) {
  let count = 0;
  for (const channel of channels) {
    const fingerprint = configFingerprint(config, channel);
    const previous = state.fingerprints[channel];
    state.fingerprints[channel] = fingerprint;
    if (!previous || previous === fingerprint) continue;
    const requeued = await prisma.leaveExternalSync.updateMany({
      where: { channel, status: "FAILED" },
      data: { status: "PENDING", attemptCount: 0, nextAttemptAt: now },
    });
    count += requeued.count;
  }
  return count;
}

/** A hash, so the stored state never holds a secret. */
export function configFingerprint(config: LeaveSyncConfig, channel: LeaveSyncChannel) {
  const parts =
    channel === "GOOGLE_CALENDAR"
      ? config.googleCalendar.state === "enabled"
        ? [
            config.googleCalendar.serviceAccount.clientEmail,
            config.googleCalendar.serviceAccount.privateKey,
            ...config.googleCalendar.domains,
          ]
        : []
      : config.slack.state === "enabled"
        ? [config.slack.botToken, config.slack.channelId]
        : [];
  return createHash("sha256").update(parts.join("\n")).digest("hex");
}

function isRecord(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getEnabledChannels(config: LeaveSyncConfig): LeaveSyncChannel[] {
  return [
    ...(config.googleCalendar.state === "enabled" ? (["GOOGLE_CALENDAR"] as const) : []),
    ...(config.slack.state === "enabled" ? (["SLACK"] as const) : []),
  ];
}

/**
 * Marks every leave the window's audit rows touched as due. Consecutive windows overlap by a
 * minute; `seen` holds the rows an earlier window already enqueued (id → time), which are passed
 * over and to which this window's rows are added, so a row is enqueued once.
 *
 * Slack only learns about a leave from its `leave.created` row: a leave recorded before the
 * channel was connected has no post, and an edit must not suddenly announce it as new.
 */
export async function enqueueChangedLeaves(input: {
  since: Date;
  now: Date;
  channels: LeaveSyncChannel[];
  seen?: Map<string, string>;
}) {
  // Paged, so a burst of changes is never cut off at a page boundary.
  const events: { id: string; action: string; targetId: string; createdAt: Date }[] = [];
  for (;;) {
    const last = events.at(-1);
    const page = await prisma.auditLog.findMany({
      where: {
        action: { in: LEAVE_AUDIT_ACTIONS },
        targetType: "leave",
        createdAt: { gte: input.since, lte: input.now },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: AUDIT_PAGE_SIZE,
      ...(last ? { cursor: { id: last.id }, skip: 1 } : {}),
      select: { id: true, action: true, targetId: true, createdAt: true },
    });
    events.push(...page);
    if (page.length < AUDIT_PAGE_SIZE) break;
  }

  const fresh = events.filter((event) => !input.seen?.has(event.id));
  for (const event of fresh) input.seen?.set(event.id, event.createdAt.toISOString());

  const createdLeaveIds = new Set(
    fresh.filter((event) => event.action === "leave.created").map((event) => event.targetId),
  );
  const leaveIds = [...new Set(fresh.map((event) => event.targetId))];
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
  /** The member's work schedule periods; empty when none is recorded or the lookup failed. */
  schedule: readonly SchedulePeriod[];
};

/**
 * Monday to Friday with no end, which is how a leave's workdays were counted before work
 * schedules existed. Only a member with no schedule periods at all (or a failed lookup) falls back
 * to it, so a Slack post never claims 0 working days for want of a schedule.
 */
const MONDAY_TO_FRIDAY: readonly SchedulePeriod[] = [
  { preset: "FULL_40", validFrom: "0001-01-01", validTo: null },
];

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
  budgetMs?: number;
}) {
  const startedAt = Date.now();
  const budgetMs = input.budgetMs ?? TICK_BUDGET_MS;
  const rows: SyncRow[] = await prisma.leaveExternalSync.findMany({
    where: {
      // FAILED rows come back once a day (see recordFailure).
      status: { in: ["PENDING", "FAILED"] },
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
  const result = { processed: 0, synced: 0, skipped: 0, retrying: 0, failed: 0 };
  if (rows.length === 0) return result;

  const leaves = await loadLeaves([...new Set(rows.map((row) => row.leaveId))]);
  const holidayDates = await loadHolidayDates([...leaves.values()]);

  for (const row of rows) {
    // The rest stay due and are picked up by the next tick.
    if (result.processed > 0 && Date.now() - startedAt >= budgetMs) break;
    result.processed += 1;
    const leave = leaves.get(row.leaveId);
    try {
      const outcome: Outcome = !leave
        ? { kind: "skipped", reason: "The leave no longer exists." }
        : row.channel === "GOOGLE_CALENDAR"
          ? await syncCalendar(row, leave, input.config, input.deps).catch((error: unknown) => {
              // Google will give the same answer on every retry, so this is a skip, like an
              // address outside the Workspace domains, not a failure to keep retrying and report.
              if (!isUnknownCalendarUser(error)) throw error;
              return {
                kind: "skipped" as const,
                reason: `${row.externalTarget ?? leave.member.email} is not a Google Workspace user (a plus address, group or deleted account).`,
              };
            })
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

  // Counted on the member's own schedule, so a part-timer's post agrees with the leave page.
  const workdays = countLeaveWorkdays({
    ...snapshot,
    holidayDates,
    schedule: leave.schedule.length > 0 ? leave.schedule : MONDAY_TO_FRIDAY,
  }).workdays;
  const text = buildSlackPost(toSyncedLeave(leave, workdays), {
    locale,
    today: getTodayIsoInTimezone(leave.member.timezone, input.now),
  });

  if (!row.externalId) {
    const marker: SlackMessageMarker = { leaveId: leave.id, kind: "post" };
    const target = { botToken, channelId };
    const ts =
      (await findEarlierSlackMessage(row, { ...target, marker }, deps)) ??
      (await postMarked(row, input.now, { ...target, text, marker }, deps));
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
    const marker: SlackMessageMarker = {
      leaveId: leave.id,
      kind: "change_note",
      to: snapshotKey(snapshot),
    };
    const target = { botToken, channelId, threadTs: row.externalId };
    const earlier = await findEarlierSlackMessage(row, { ...target, marker }, deps);
    if (!earlier) {
      await postMarked(
        row,
        input.now,
        { ...target, text: buildSlackChangeNote(published, locale), marker },
        deps,
      );
    }
  }
  return written("leave.slack_updated", {
    eventId: row.externalId,
    target: channelId,
    snapshot,
    removed: false,
  });
}

/**
 * Slack has no idempotency key, so a post whose answer was lost (a timeout, or a crash before the
 * row was written) would be made again by the retry. A post carries its leave in its metadata, and
 * a row that was tried before looks for it first. Reading the channel needs `channels:history`;
 * without that scope the lookup is skipped and the retry posts, as it did before.
 */
async function findEarlierSlackMessage(
  row: SyncRow,
  input: { botToken: string; channelId: string; threadTs?: string; marker: SlackMessageMarker },
  deps: SlackDeps,
) {
  if (!row.lastAttemptAt) return null;
  try {
    return await findSlackMessage(
      { ...input, oldest: new Date(row.lastAttemptAt.getTime() - SLACK_LOOKBACK_MS) },
      deps,
    );
  } catch (error) {
    if (error instanceof SlackError && SLACK_LOOKUP_UNAVAILABLE.has(error.code)) {
      console.warn(
        `[leave-sync] Cannot look for an earlier Slack post (${error.code}); posting again. Add the channels:history (or, for a private channel, groups:history) scope to rule out duplicates.`,
      );
      return null;
    }
    throw error;
  }
}

const SLACK_LOOKUP_UNAVAILABLE = new Set(["missing_scope", "not_allowed_token_type"]);

/** Records the attempt before the post, so a lost answer is looked for on the retry. */
async function postMarked(
  row: SyncRow,
  now: Date,
  input: {
    botToken: string;
    channelId: string;
    threadTs?: string;
    text: string;
    marker: SlackMessageMarker;
  },
  deps: SlackDeps,
) {
  await prisma.leaveExternalSync.update({ where: { id: row.id }, data: { lastAttemptAt: now } });
  row.lastAttemptAt = now;
  return postSlackMessage(input, deps);
}

function snapshotKey(snapshot: LeaveSnapshot) {
  return `${snapshot.startDate}/${snapshot.endDate}/${snapshot.dayPart}`;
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
          attemptCount: 0,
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
        : { status: "SYNCED", attemptCount: 0, lastError: null, syncedAt: now },
  });
}

/**
 * Schedules the next try, or gives up after the last one and from then on tries once a day.
 * Answers whether it gave up.
 */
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
      nextAttemptAt: new Date(
        now.getTime() + (gaveUp ? FAILED_RETRY_DELAY_MS : (RETRY_DELAYS_MS[attempt - 1] ?? 0)),
      ),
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
      memberId: true,
      member: { select: { email: true, displayName: true, timezone: true } },
    },
  });
  // Like the holidays, a failed lookup only costs the Slack post's workday count.
  const schedules = await listSchedulePeriods([
    ...new Set(leaves.map((leave) => leave.memberId)),
  ]).catch(() => new Map<string, SchedulePeriod[]>());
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
        schedule: schedules.get(leave.memberId) ?? [],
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
