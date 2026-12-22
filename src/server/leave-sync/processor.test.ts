import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LeaveSyncConfig } from "./config";

const db = vi.hoisted(() => ({
  $transaction: vi.fn(async (operations: Promise<unknown>[]) => Promise.all(operations)),
  auditLog: { findMany: vi.fn(), create: vi.fn(async () => ({})) },
  leave: { findMany: vi.fn() },
  transferredWorkday: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  employmentSchedule: { findMany: vi.fn() },
  notificationConfiguration: { findUnique: vi.fn() },
  jobRun: { findUnique: vi.fn(), create: vi.fn(async () => ({})), upsert: vi.fn(async () => ({})) },
  leaveExternalSync: {
    findMany: vi.fn(),
    upsert: vi.fn(async () => ({})),
    updateMany: vi.fn(async () => ({ count: 1 })),
    update: vi.fn(async () => ({})),
    createMany: vi.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })),
  },
}));
const google = vi.hoisted(() => ({
  upsertOutOfOfficeEvent: vi.fn(async () => undefined),
  deleteOutOfOfficeEvent: vi.fn(async () => undefined),
}));
const slack = vi.hoisted(() => {
  class SlackError extends Error {
    constructor(
      message: string,
      readonly code: string,
    ) {
      super(message);
    }
  }
  return {
    SlackError,
    postSlackMessage: vi.fn(async () => "1797800000.000100"),
    updateSlackMessage: vi.fn(async () => undefined),
    findSlackMessage: vi.fn(async (): Promise<string | null> => null),
  };
});

vi.mock("@/src/server/db/client", () => ({ prisma: db }));
vi.mock("@/src/server/leave/holidays", () => ({
  getPublicHolidaysInRange: vi.fn(async () => [
    { date: "2027-01-06", localName: "Teszt", name: "Test holiday" },
  ]),
}));
vi.mock("./google-calendar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./google-calendar")>()),
  ...google,
}));
vi.mock("./slack", () => slack);

const {
  configFingerprint,
  enqueueChangedLeaves,
  processDueLeaveSyncs,
  syncLeavesToExternalChannels,
  windowStart,
} = await import("./processor");
const { GoogleCalendarError } = await import("./google-calendar");

const now = new Date("2026-12-21T09:00:00.000Z");
const leaveId = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const memberId = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const eventId = "sh0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const serviceAccount = { clientEmail: "sa@example.iam.gserviceaccount.com", privateKey: "key" };
const config: LeaveSyncConfig = {
  googleCalendar: { state: "enabled", serviceAccount, domains: ["example.com"] },
  slack: { state: "enabled", botToken: "xoxb-test", channelId: "C0OOO" },
  locale: "en",
};
const both = ["GOOGLE_CALENDAR", "SLACK"] as const;

function leaveRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: leaveId,
    startDate: new Date("2027-01-04T00:00:00.000Z"),
    endDate: new Date("2027-01-08T00:00:00.000Z"),
    dayPart: "FULL",
    deletedAt: null,
    memberId,
    member: { email: "anna@example.com", displayName: "Eszter Anna", timezone: "Europe/Budapest" },
    ...overrides,
  };
}

/** An employment schedule row as `listSchedulePeriods` reads it, open since 2020. */
function schedulePeriod(preset: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `period-${preset}`,
    memberId,
    preset,
    validFrom: new Date("2020-01-01T00:00:00.000Z"),
    validTo: null,
    needsReview: false,
    ...overrides,
  };
}

function postedText() {
  return (slack.postSlackMessage.mock.calls.at(-1) as unknown as [{ text: string }])[0].text;
}

function syncRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "row-1",
    leaveId,
    channel: "GOOGLE_CALENDAR",
    externalId: null,
    externalTarget: null,
    published: null,
    attemptCount: 0,
    lastAttemptAt: null,
    ...overrides,
  };
}

const publishedWeek = {
  startDate: "2027-01-04",
  endDate: "2027-01-08",
  dayPart: "FULL",
  removed: false,
};

const BACKFILL_KEY = "leave_sync:google_calendar:backfill";
const STATE_KEY = "leave_sync:state";
let syncState: Record<string, unknown> | null;
let backfillDone: boolean;

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps queued *Once values; reset the ones a failing test could leave behind.
  for (const mock of [
    db.auditLog.findMany,
    db.leave.findMany,
    db.employmentSchedule.findMany,
    db.leaveExternalSync.findMany,
    db.notificationConfiguration.findUnique,
  ]) {
    mock.mockReset();
  }
  db.auditLog.findMany.mockResolvedValue([]);
  db.leave.findMany.mockResolvedValue([leaveRecord()]);
  db.employmentSchedule.findMany.mockResolvedValue([schedulePeriod("FULL_40")]);
  db.leaveExternalSync.findMany.mockResolvedValue([]);
  syncState = null;
  backfillDone = true;
  db.jobRun.findUnique.mockImplementation(
    async ({ where }: { where: { idempotencyKey: string } }) => {
      if (where.idempotencyKey === BACKFILL_KEY) return backfillDone ? { id: "done" } : null;
      if (where.idempotencyKey === STATE_KEY) return syncState ? { metadata: syncState } : null;
      return null;
    },
  );
});

function savedState() {
  const call = db.jobRun.upsert.mock.calls.at(-1) as unknown as
    | [
        {
          update: {
            metadata: {
              cursors: Record<string, string>;
              fingerprints: Record<string, string>;
              seen: Record<string, { id: string; at: string }[]>;
            };
          };
        },
      ]
    | undefined;
  return call?.[0].update.metadata;
}

function auditWindows() {
  return (
    db.auditLog.findMany.mock.calls as unknown as [
      { where: { createdAt: { gte: Date; lte: Date } } },
    ][]
  ).map(([query]) => query.where.createdAt.gte.toISOString());
}

async function processOne(row: ReturnType<typeof syncRow>) {
  db.leaveExternalSync.findMany.mockResolvedValueOnce([row]);
  return processDueLeaveSyncs({ now, config, channels: [...both] });
}

function rowUpdate() {
  return (db.leaveExternalSync.update.mock.calls.at(-1) as unknown as [{ data: unknown }])[0].data;
}

function auditedAction() {
  return (db.auditLog.create.mock.calls.at(-1) as unknown as [{ data: { action: string } }])[0]
    .data;
}

describe("enqueueing changed leave", () => {
  it("marks a recorded leave due for both channels", async () => {
    db.auditLog.findMany.mockResolvedValueOnce([
      { id: "a1", action: "leave.created", targetId: leaveId },
    ]);
    await enqueueChangedLeaves({ since: now, now, channels: [...both] });

    expect(db.leaveExternalSync.upsert).toHaveBeenCalledTimes(2);
    expect(db.leaveExternalSync.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { leaveId_channel: { leaveId, channel: "SLACK" } },
        create: { leaveId, channel: "SLACK", nextAttemptAt: now },
      }),
    );
  });

  it("never announces on Slack a leave it did not see recorded, only refreshes an existing post", async () => {
    db.auditLog.findMany.mockResolvedValueOnce([
      { id: "a1", action: "leave.updated", targetId: leaveId },
    ]);
    await enqueueChangedLeaves({ since: now, now, channels: [...both] });

    expect(db.leaveExternalSync.upsert).toHaveBeenCalledTimes(1);
    expect(db.leaveExternalSync.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { leaveId_channel: { leaveId, channel: "GOOGLE_CALENDAR" } },
      }),
    );
    expect(db.leaveExternalSync.updateMany).toHaveBeenCalledWith({
      where: { leaveId, channel: "SLACK" },
      data: { status: "PENDING", attemptCount: 0, nextAttemptAt: now },
    });
  });

  it("reads every page of a burst of changes instead of stopping at the first thousand", async () => {
    const page = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `a${from + index}`,
        action: "leave.created",
        targetId: `leave-${from + index}`,
      }));
    db.auditLog.findMany
      .mockResolvedValueOnce(page(0, 1_000))
      .mockResolvedValueOnce(page(1_000, 3));

    const count = await enqueueChangedLeaves({ since: now, now, channels: ["GOOGLE_CALENDAR"] });

    expect(count).toBe(1_003);
    expect(db.auditLog.findMany).toHaveBeenCalledTimes(2);
    expect(db.auditLog.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: { id: "a999" }, skip: 1 }),
    );
  });

  it("stops after a short page without asking for another", async () => {
    db.auditLog.findMany.mockResolvedValueOnce([
      { id: "a1", action: "leave.created", targetId: leaveId },
    ]);
    await enqueueChangedLeaves({ since: now, now, channels: ["GOOGLE_CALENDAR"] });
    expect(db.auditLog.findMany).toHaveBeenCalledTimes(1);
  });
});

describe("the sync's own cursors", () => {
  const earlier = new Date(now.getTime() - 10 * 60_000);

  it("starts a channel without a cursor at the dispatcher's window, then saves one per channel", async () => {
    await syncLeavesToExternalChannels({ since: earlier, now, config });

    expect(auditWindows()).toEqual([earlier.toISOString(), earlier.toISOString()]);
    expect(savedState()?.cursors).toEqual({
      GOOGLE_CALENDAR: now.toISOString(),
      SLACK: now.toISOString(),
    });
  });

  it("reads from a minute before each channel's own cursor, not from the dispatcher's window", async () => {
    syncState = {
      cursors: { GOOGLE_CALENDAR: "2026-12-21T08:00:00.000Z", SLACK: "2026-12-21T08:30:00.000Z" },
      fingerprints: {},
    };
    await syncLeavesToExternalChannels({ since: earlier, now, config });

    expect(auditWindows()).toEqual(["2026-12-21T07:59:00.000Z", "2026-12-21T08:29:00.000Z"]);
  });

  it("keeps every cursor where it was when enqueueing fails, so nothing in the gap is lost", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    syncState = { cursors: { GOOGLE_CALENDAR: "2026-12-21T08:00:00.000Z" }, fingerprints: {} };
    db.auditLog.findMany.mockRejectedValueOnce(new Error("db blip"));

    const result = await syncLeavesToExternalChannels({ since: earlier, now, config });

    expect(result.enqueued).toBe(0);
    expect(db.jobRun.upsert).not.toHaveBeenCalled();
  });

  it("still processes the rows already due when enqueueing fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.auditLog.findMany.mockRejectedValueOnce(new Error("db blip"));
    db.leaveExternalSync.findMany.mockResolvedValueOnce([syncRow()]);

    const result = await syncLeavesToExternalChannels({ since: earlier, now, config });

    expect(result).toMatchObject({ processed: 1, synced: 1 });
    expect(google.upsertOutOfOfficeEvent).toHaveBeenCalledTimes(1);
  });

  it("leaves a switched-off channel's cursor alone, so it catches up when switched back on", async () => {
    syncState = {
      cursors: { GOOGLE_CALENDAR: "2026-12-21T08:00:00.000Z", SLACK: "2026-12-20T09:00:00.000Z" },
      fingerprints: {},
    };
    await syncLeavesToExternalChannels({
      since: earlier,
      now,
      config: { ...config, slack: { state: "disabled" } },
    });

    expect(auditWindows()).toEqual(["2026-12-21T07:59:00.000Z"]);
    expect(savedState()?.cursors).toEqual({
      GOOGLE_CALENDAR: now.toISOString(),
      SLACK: "2026-12-20T09:00:00.000Z",
    });
  });

  it("replays at most two weeks of a long pause", () => {
    expect(windowStart("2026-01-01T00:00:00.000Z", earlier, now).toISOString()).toBe(
      "2026-12-07T09:00:00.000Z",
    );
  });

  it.each([undefined, "", "not a date"])(
    "falls back to the dispatcher's window for cursor %j",
    (cursor) => {
      expect(windowStart(cursor, earlier, now)).toBe(earlier);
    },
  );
});

describe("rows that gave up", () => {
  it("are retried at once with fresh attempts after the channel's configuration changes", async () => {
    syncState = {
      cursors: {},
      fingerprints: {
        GOOGLE_CALENDAR: "an older configuration",
        SLACK: configFingerprint(config, "SLACK"),
      },
    };
    db.leaveExternalSync.updateMany.mockResolvedValueOnce({ count: 3 });

    const result = await syncLeavesToExternalChannels({ since: now, now, config });

    expect(db.leaveExternalSync.updateMany).toHaveBeenCalledTimes(1);
    expect(db.leaveExternalSync.updateMany).toHaveBeenCalledWith({
      where: { channel: "GOOGLE_CALENDAR", status: "FAILED" },
      data: { status: "PENDING", attemptCount: 0, nextAttemptAt: now },
    });
    expect(result.enqueued).toBe(3);
    expect(savedState()?.fingerprints.GOOGLE_CALENDAR).toBe(
      configFingerprint(config, "GOOGLE_CALENDAR"),
    );
  });

  it("are not requeued when the configuration is unchanged", async () => {
    syncState = {
      cursors: {},
      fingerprints: {
        GOOGLE_CALENDAR: configFingerprint(config, "GOOGLE_CALENDAR"),
        SLACK: configFingerprint(config, "SLACK"),
      },
    };
    await syncLeavesToExternalChannels({ since: now, now, config });
    expect(db.leaveExternalSync.updateMany).not.toHaveBeenCalled();
  });

  it("are not requeued on the very first run, which only records the configuration", async () => {
    await syncLeavesToExternalChannels({ since: now, now, config });
    expect(db.leaveExternalSync.updateMany).not.toHaveBeenCalled();
    expect(Object.keys(savedState()?.fingerprints ?? {})).toEqual(["GOOGLE_CALENDAR", "SLACK"]);
  });

  it("never store a secret in the fingerprint", () => {
    const fingerprint = configFingerprint(config, "SLACK");
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint).not.toContain("xoxb");
    expect(
      configFingerprint(
        { ...config, slack: { ...config.slack, botToken: "xoxb-other" } } as LeaveSyncConfig,
        "SLACK",
      ),
    ).not.toBe(fingerprint);
  });

  it("are picked up again with the pending ones once they are due", async () => {
    await processDueLeaveSyncs({ now, config, channels: [...both] });
    expect(db.leaveExternalSync.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ["PENDING", "FAILED"] } }),
      }),
    );
  });
});

describe("the dispatcher tick", () => {
  it("does nothing while no channel is configured", async () => {
    const result = await syncLeavesToExternalChannels({
      since: now,
      now,
      config: { googleCalendar: { state: "disabled" }, slack: { state: "disabled" }, locale: "en" },
    });
    expect(result.processed).toBe(0);
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
  });

  it("publishes the calendar's existing future leave once, and Slack's never", async () => {
    backfillDone = false;
    db.leave.findMany.mockResolvedValueOnce([{ id: "a" }, { id: "b" }]);

    const result = await syncLeavesToExternalChannels({ since: now, now, config });

    expect(result.enqueued).toBe(2);
    expect(db.leaveExternalSync.createMany).toHaveBeenCalledWith({
      data: [
        { leaveId: "a", channel: "GOOGLE_CALENDAR", nextAttemptAt: now },
        { leaveId: "b", channel: "GOOGLE_CALENDAR", nextAttemptAt: now },
      ],
      skipDuplicates: true,
    });
    expect(db.jobRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ idempotencyKey: "leave_sync:google_calendar:backfill" }),
      }),
    );
  });

  it("does not repeat the calendar backfill once it has run", async () => {
    await syncLeavesToExternalChannels({ since: now, now, config });
    expect(db.leaveExternalSync.createMany).not.toHaveBeenCalled();
  });

  it("swallows a failure so the notifications in the same tick still run", async () => {
    db.auditLog.findMany.mockRejectedValue(new Error("db down"));
    db.leaveExternalSync.findMany.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(syncLeavesToExternalChannels({ since: now, now, config })).resolves.toMatchObject({
      processed: 0,
    });
  });
});

describe("Google Calendar", () => {
  it("creates the event in the member's own calendar and audits the write", async () => {
    await processOne(syncRow());

    expect(google.upsertOutOfOfficeEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        calendarOwner: "anna@example.com",
        eventId,
        leaveId,
        exists: false,
        event: expect.objectContaining({ summary: "Eszter Anna – OoO" }),
      }),
      {},
    );
    expect(rowUpdate()).toMatchObject({
      status: "SYNCED",
      externalId: eventId,
      externalTarget: "anna@example.com",
      published: publishedWeek,
    });
    expect(auditedAction()).toMatchObject({
      action: "leave.calendar_created",
      actorMemberId: null,
      targetType: "leave",
      targetId: leaveId,
      after: { channel: "google_calendar", calendarOwner: "anna@example.com", eventId },
    });
  });

  it("makes no call when the calendar already shows the leave", async () => {
    await processOne(syncRow({ externalId: eventId, published: publishedWeek }));
    expect(google.upsertOutOfOfficeEvent).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
    expect(rowUpdate()).toMatchObject({ status: "SYNCED" });
  });

  it("moves the event when an admin changes the dates", async () => {
    await processOne(
      syncRow({
        externalId: eventId,
        externalTarget: "anna@example.com",
        published: { ...publishedWeek, endDate: "2027-01-06" },
      }),
    );
    expect(google.upsertOutOfOfficeEvent).toHaveBeenCalledWith(
      expect.objectContaining({ exists: true }),
      {},
    );
    expect(auditedAction()).toMatchObject({ action: "leave.calendar_updated" });
  });

  it("treats an earlier attempt as possibly written, so a lost answer cannot duplicate", async () => {
    await processOne(syncRow({ attemptCount: 1, lastAttemptAt: now }));
    expect(google.upsertOutOfOfficeEvent).toHaveBeenCalledWith(
      expect.objectContaining({ exists: true }),
      {},
    );
  });

  it("removes the event of a deleted leave", async () => {
    db.leave.findMany.mockResolvedValueOnce([leaveRecord({ deletedAt: now })]);
    await processOne(
      syncRow({
        externalId: eventId,
        externalTarget: "anna@example.com",
        published: publishedWeek,
      }),
    );
    expect(google.deleteOutOfOfficeEvent).toHaveBeenCalledWith(
      { serviceAccount, calendarOwner: "anna@example.com", eventId },
      {},
    );
    expect(rowUpdate()).toMatchObject({ published: { ...publishedWeek, removed: true } });
    expect(auditedAction()).toMatchObject({ action: "leave.calendar_removed" });
  });

  it("does not call Google for a leave deleted before it was ever published", async () => {
    db.leave.findMany.mockResolvedValueOnce([leaveRecord({ deletedAt: now })]);
    await processOne(syncRow());
    expect(google.deleteOutOfOfficeEvent).not.toHaveBeenCalled();
    expect(google.upsertOutOfOfficeEvent).not.toHaveBeenCalled();
  });

  it("skips a member outside the Workspace domains", async () => {
    db.leave.findMany.mockResolvedValueOnce([
      leaveRecord({
        member: {
          email: "anna@gmail.com",
          displayName: "Eszter Anna",
          timezone: "Europe/Budapest",
        },
      }),
    ]);
    await processOne(syncRow());
    expect(google.upsertOutOfOfficeEvent).not.toHaveBeenCalled();
    expect(rowUpdate()).toMatchObject({
      status: "SKIPPED",
      lastError: "anna@gmail.com is outside the Workspace domains.",
    });
  });
});

describe("a calendar owner Google does not know", () => {
  const tokenError = (description: string) =>
    new GoogleCalendarError(`Token exchange failed: invalid_grant – ${description}`, 400, {
      code: "invalid_grant",
      description,
    });

  it("is skipped with the reason, not retried, when the address is no Workspace user", async () => {
    db.leave.findMany.mockResolvedValueOnce([
      leaveRecord({
        member: {
          email: "balazs+admin@example.com",
          displayName: "Balázs Admin",
          timezone: "Europe/Budapest",
        },
      }),
    ]);
    google.upsertOutOfOfficeEvent.mockRejectedValueOnce(tokenError("Invalid email or User ID"));

    const result = await processOne(syncRow());

    expect(result).toMatchObject({ skipped: 1, retrying: 0, failed: 0 });
    expect(rowUpdate()).toMatchObject({
      status: "SKIPPED",
      lastError: expect.stringContaining("balazs+admin@example.com is not a Google Workspace user"),
    });
  });

  it("keeps retrying any other refused token, such as a revoked key", async () => {
    google.upsertOutOfOfficeEvent.mockRejectedValueOnce(tokenError("Invalid JWT Signature."));

    const result = await processOne(syncRow());

    expect(result).toMatchObject({ skipped: 0, retrying: 1 });
    expect(rowUpdate()).toMatchObject({ status: "PENDING", attemptCount: 1 });
  });

  it("keeps retrying when the delegation is missing", async () => {
    google.upsertOutOfOfficeEvent.mockRejectedValueOnce(
      new GoogleCalendarError("Token exchange failed: unauthorized_client", 401, {
        code: "unauthorized_client",
        description: "Client is unauthorized to retrieve access tokens using this method.",
      }),
    );

    await expect(processOne(syncRow())).resolves.toMatchObject({ retrying: 1 });
  });
});

describe("the minute the windows overlap", () => {
  const earlier = new Date(now.getTime() - 10 * 60_000);
  const createdAt = new Date(now.getTime() - 20_000);
  const created = { id: "a1", action: "leave.created", targetId: leaveId, createdAt };

  it("enqueues an audit row once, even though the next window reads it again", async () => {
    const seen = new Map<string, string>();
    db.auditLog.findMany.mockResolvedValueOnce([created]);
    await expect(
      enqueueChangedLeaves({ since: earlier, now, channels: ["GOOGLE_CALENDAR"], seen }),
    ).resolves.toBe(1);
    expect(seen.get("a1")).toBe(createdAt.toISOString());

    db.leaveExternalSync.upsert.mockClear();
    db.auditLog.findMany.mockResolvedValueOnce([created]);
    await expect(
      enqueueChangedLeaves({ since: earlier, now, channels: ["GOOGLE_CALENDAR"], seen }),
    ).resolves.toBe(0);
    // Re-marking it due would reset a failing row's attempts and retry it at once.
    expect(db.leaveExternalSync.upsert).not.toHaveBeenCalled();
  });

  it("still enqueues a new change to the same leave inside the overlap", async () => {
    const seen = new Map([["a1", createdAt.toISOString()]]);
    db.auditLog.findMany.mockResolvedValueOnce([
      created,
      { id: "a2", action: "leave.updated", targetId: leaveId, createdAt: now },
    ]);

    await expect(
      enqueueChangedLeaves({ since: earlier, now, channels: ["GOOGLE_CALENDAR"], seen }),
    ).resolves.toBe(1);
    expect(db.leaveExternalSync.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ attemptCount: 0 }) }),
    );
  });

  it("does not announce an edit in Slack as new because its creation was seen earlier", async () => {
    const seen = new Map([["a1", createdAt.toISOString()]]);
    db.auditLog.findMany.mockResolvedValueOnce([
      created,
      { id: "a2", action: "leave.updated", targetId: leaveId, createdAt: now },
    ]);

    await enqueueChangedLeaves({ since: earlier, now, channels: ["SLACK"], seen });

    expect(db.leaveExternalSync.upsert).not.toHaveBeenCalled();
    expect(db.leaveExternalSync.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { leaveId, channel: "SLACK" } }),
    );
  });

  it("carries the rows the next overlap can read in the saved state, and drops older ones", async () => {
    syncState = {
      cursors: { GOOGLE_CALENDAR: new Date(now.getTime() - 15_000).toISOString() },
      fingerprints: {},
      seen: {
        GOOGLE_CALENDAR: [
          { id: "old", at: new Date(now.getTime() - 5 * 60_000).toISOString() },
          { id: "a1", at: createdAt.toISOString() },
        ],
      },
    };
    db.auditLog.findMany.mockResolvedValueOnce([
      created,
      { id: "a2", action: "leave.updated", targetId: leaveId, createdAt: now },
    ]);

    const result = await syncLeavesToExternalChannels({
      since: earlier,
      now,
      config: { ...config, slack: { state: "disabled" } },
    });

    expect(result.enqueued).toBe(1);
    expect(savedState()?.seen.GOOGLE_CALENDAR).toEqual([
      { id: "a1", at: createdAt.toISOString() },
      { id: "a2", at: now.toISOString() },
    ]);
  });

  it("starts from an empty memory when the saved state predates it", async () => {
    syncState = { cursors: { GOOGLE_CALENDAR: now.toISOString() }, fingerprints: {} };
    db.auditLog.findMany.mockResolvedValueOnce([created]);

    const result = await syncLeavesToExternalChannels({
      since: earlier,
      now,
      config: { ...config, slack: { state: "disabled" } },
    });

    expect(result.enqueued).toBe(1);
  });
});

describe("Slack", () => {
  it("posts a new leave with its workday count, skipping the holiday", async () => {
    await processOne(syncRow({ channel: "SLACK" }));
    expect(slack.postSlackMessage).toHaveBeenCalledWith(
      {
        botToken: "xoxb-test",
        channelId: "C0OOO",
        text: ":spiral_calendar_pad: *Eszter Anna* is out of office\nMon, Jan 4 – Fri, Jan 8, 2027 · 4 working days",
        marker: { leaveId, kind: "post" },
      },
      {},
    );
    // A first attempt has nothing to look for.
    expect(slack.findSlackMessage).not.toHaveBeenCalled();
    expect(rowUpdate()).toMatchObject({ externalId: "1797800000.000100", externalTarget: "C0OOO" });
    expect(auditedAction()).toMatchObject({
      action: "leave.slack_posted",
      after: { channel: "slack", slackChannelId: "C0OOO", messageTs: "1797800000.000100" },
    });
  });

  it("counts the workdays on the member's own work schedule", async () => {
    // 32 hours a week has Friday off: Mon, Tue and Thu remain once the Wednesday holiday is out.
    db.employmentSchedule.findMany.mockResolvedValueOnce([schedulePeriod("PART_32")]);
    await processOne(syncRow({ channel: "SLACK" }));
    expect(db.employmentSchedule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { memberId: { in: [memberId] } } }),
    );
    expect(postedText()).toMatch(/Mon, Jan 4 – Fri, Jan 8, 2027 · 3 working days$/);
    expect(rowUpdate()).toMatchObject({ externalId: "1797800000.000100" });
  });

  it("counts only the days a schedule change leaves on", async () => {
    // Full time until Wednesday, then 32 hours: the Friday drops out, the holiday stays out.
    db.employmentSchedule.findMany.mockResolvedValueOnce([
      schedulePeriod("FULL_40", { validTo: new Date("2027-01-06T00:00:00.000Z") }),
      schedulePeriod("PART_32", { validFrom: new Date("2027-01-07T00:00:00.000Z") }),
    ]);
    await processOne(syncRow({ channel: "SLACK" }));
    expect(postedText()).toMatch(/· 3 working days$/);
  });

  it("falls back to Monday to Friday for a member with no schedule", async () => {
    db.employmentSchedule.findMany.mockResolvedValueOnce([]);
    await processOne(syncRow({ channel: "SLACK" }));
    expect(postedText()).toMatch(/· 4 working days$/);
  });

  it("still posts, counting Monday to Friday, when the schedule lookup fails", async () => {
    db.employmentSchedule.findMany.mockRejectedValueOnce(new Error("connection reset"));
    const result = await processOne(syncRow({ channel: "SLACK" }));
    expect(postedText()).toMatch(/· 4 working days$/);
    expect(result).toMatchObject({ synced: 1, retrying: 0, failed: 0 });
  });

  it("does not repost a published leave when only the schedule changed", async () => {
    // The count is not part of what was published, so a schedule edit alone changes nothing.
    db.employmentSchedule.findMany.mockResolvedValueOnce([schedulePeriod("PART_32")]);
    await processOne(
      syncRow({
        channel: "SLACK",
        externalId: "1",
        externalTarget: "C0OOO",
        published: publishedWeek,
      }),
    );
    expect(slack.updateSlackMessage).not.toHaveBeenCalled();
    expect(slack.postSlackMessage).not.toHaveBeenCalled();
  });

  it("edits the post and names the old dates in its thread", async () => {
    await processOne(
      syncRow({
        channel: "SLACK",
        externalId: "1",
        externalTarget: "C0OOO",
        published: { ...publishedWeek, endDate: "2027-01-05" },
      }),
    );
    expect(slack.updateSlackMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ts: "1", text: expect.stringContaining("Fri, Jan 8, 2027") }),
      {},
    );
    expect(slack.postSlackMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadTs: "1",
        text: "_Dates updated (previously Mon, Jan 4 – Tue, Jan 5, 2027)_",
      }),
      {},
    );
    expect(auditedAction()).toMatchObject({ action: "leave.slack_updated" });
  });

  it("strikes the post of a cancelled leave through", async () => {
    db.leave.findMany.mockResolvedValueOnce([leaveRecord({ deletedAt: now })]);
    await processOne(
      syncRow({
        channel: "SLACK",
        externalId: "1",
        externalTarget: "C0OOO",
        published: publishedWeek,
      }),
    );
    expect(slack.updateSlackMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ts: "1", text: expect.stringMatching(/^~.*~\n_Cancelled_$/) }),
      {},
    );
    expect(auditedAction()).toMatchObject({ action: "leave.slack_cancelled" });
  });
});

describe("Slack retries never post twice", () => {
  const earlierAttempt = new Date(now.getTime() - 60_000);

  it("records the attempt before posting, so a lost answer is looked for next time", async () => {
    const order: string[] = [];
    db.leaveExternalSync.update.mockImplementationOnce(async () => {
      order.push("attempt recorded");
      return {};
    });
    slack.postSlackMessage.mockImplementationOnce(async () => {
      order.push("posted");
      return "1797800000.000100";
    });
    await processOne(syncRow({ channel: "SLACK" }));

    expect(order).toEqual(["attempt recorded", "posted"]);
    expect(db.leaveExternalSync.update.mock.calls[0]).toEqual([
      { where: { id: "row-1" }, data: { lastAttemptAt: now } },
    ]);
  });

  it("adopts the post an earlier attempt made instead of posting again", async () => {
    slack.findSlackMessage.mockResolvedValueOnce("1797700000.000900");
    await processOne(syncRow({ channel: "SLACK", lastAttemptAt: earlierAttempt }));

    expect(slack.findSlackMessage).toHaveBeenCalledWith(
      {
        botToken: "xoxb-test",
        channelId: "C0OOO",
        marker: { leaveId, kind: "post" },
        oldest: new Date(earlierAttempt.getTime() - 5 * 60_000),
      },
      {},
    );
    expect(slack.postSlackMessage).not.toHaveBeenCalled();
    expect(rowUpdate()).toMatchObject({ status: "SYNCED", externalId: "1797700000.000900" });
    expect(auditedAction()).toMatchObject({ action: "leave.slack_posted" });
  });

  it("posts when the earlier attempt left nothing in the channel", async () => {
    await processOne(syncRow({ channel: "SLACK", lastAttemptAt: earlierAttempt }));
    expect(slack.findSlackMessage).toHaveBeenCalledTimes(1);
    expect(slack.postSlackMessage).toHaveBeenCalledTimes(1);
  });

  it("posts anyway, with a warning, when the bot may not read the channel", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    slack.findSlackMessage.mockRejectedValueOnce(
      new slack.SlackError("Slack conversations.history failed: missing_scope", "missing_scope"),
    );
    await processOne(syncRow({ channel: "SLACK", lastAttemptAt: earlierAttempt }));

    expect(slack.postSlackMessage).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("channels:history"));
  });

  it("does not post when the lookup itself fails for another reason, and retries later", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    slack.findSlackMessage.mockRejectedValueOnce(
      new slack.SlackError("Slack conversations.history failed: ratelimited", "ratelimited"),
    );
    const result = await processOne(syncRow({ channel: "SLACK", lastAttemptAt: earlierAttempt }));

    expect(slack.postSlackMessage).not.toHaveBeenCalled();
    expect(result).toMatchObject({ retrying: 1 });
  });

  const editedRow = () =>
    syncRow({
      channel: "SLACK",
      externalId: "1",
      externalTarget: "C0OOO",
      published: { ...publishedWeek, endDate: "2027-01-05" },
      lastAttemptAt: earlierAttempt,
    });

  it("does not repeat a change note an earlier attempt already posted", async () => {
    slack.findSlackMessage.mockResolvedValueOnce("2");
    await processOne(editedRow());

    expect(slack.findSlackMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadTs: "1",
        marker: { leaveId, kind: "change_note", to: "2027-01-04/2027-01-08/FULL" },
      }),
      {},
    );
    expect(slack.updateSlackMessage).toHaveBeenCalledTimes(1);
    expect(slack.postSlackMessage).not.toHaveBeenCalled();
    expect(auditedAction()).toMatchObject({ action: "leave.slack_updated" });
  });

  it("posts the change note when the thread does not have it yet", async () => {
    await processOne(editedRow());
    expect(slack.postSlackMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadTs: "1",
        marker: { leaveId, kind: "change_note", to: "2027-01-04/2027-01-08/FULL" },
      }),
      {},
    );
  });
});

describe("the tick's time budget", () => {
  it("stops starting new rows once the budget is spent and leaves the rest due", async () => {
    db.leaveExternalSync.findMany.mockResolvedValueOnce([
      syncRow({ id: "row-1" }),
      syncRow({ id: "row-2" }),
      syncRow({ id: "row-3" }),
    ]);
    const result = await processDueLeaveSyncs({ now, config, channels: [...both], budgetMs: 0 });

    expect(result.processed).toBe(1);
    expect(google.upsertOutOfOfficeEvent).toHaveBeenCalledTimes(1);
  });

  it("works through the whole batch while there is time left", async () => {
    db.leaveExternalSync.findMany.mockResolvedValueOnce([
      syncRow({ id: "row-1" }),
      syncRow({ id: "row-2" }),
    ]);
    const result = await processDueLeaveSyncs({ now, config, channels: [...both] });
    expect(result).toMatchObject({ processed: 2, synced: 2 });
  });
});

describe("retries", () => {
  it("tries again a minute later, then backs off", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    slack.postSlackMessage.mockRejectedValueOnce(
      new Error("Slack chat.postMessage failed: not_in_channel"),
    );
    const result = await processOne(syncRow({ channel: "SLACK" }));

    expect(result).toMatchObject({ retrying: 1, failed: 0 });
    expect(rowUpdate()).toEqual({
      status: "PENDING",
      attemptCount: 1,
      lastAttemptAt: now,
      nextAttemptAt: new Date(now.getTime() + 60_000),
      lastError: "Slack chat.postMessage failed: not_in_channel",
    });
  });

  it("gives up after the last attempt, for the system check to report", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    google.upsertOutOfOfficeEvent.mockRejectedValueOnce(new Error("unauthorized_client"));
    const result = await processOne(syncRow({ attemptCount: 7, lastAttemptAt: now }));

    expect(result).toMatchObject({ failed: 1 });
    expect(rowUpdate()).toMatchObject({
      status: "FAILED",
      attemptCount: 8,
      // Not forever: a fixed setup heals it on the daily retry.
      nextAttemptAt: new Date(now.getTime() + 24 * 3_600_000),
    });
  });

  it("keeps a row that gave up on its daily retry when it fails again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    google.upsertOutOfOfficeEvent.mockRejectedValueOnce(new Error("unauthorized_client"));
    await processOne(syncRow({ attemptCount: 8, lastAttemptAt: now }));
    expect(rowUpdate()).toMatchObject({
      status: "FAILED",
      attemptCount: 9,
      nextAttemptAt: new Date(now.getTime() + 24 * 3_600_000),
    });
  });

  it("clears the attempt count once a retry succeeds", async () => {
    await processOne(syncRow({ attemptCount: 5, lastAttemptAt: now }));
    expect(rowUpdate()).toMatchObject({ status: "SYNCED", attemptCount: 0, lastError: null });
  });
});

describe("the settings a tick runs with", () => {
  const earlier = new Date(now.getTime() - 10 * 60_000);

  it("posts to the channel an admin chose when no config is passed in", async () => {
    vi.stubEnv("LEAVE_SYNC_GOOGLE_SERVICE_ACCOUNT_KEY", "");
    vi.stubEnv("LEAVE_SYNC_SLACK_BOT_TOKEN", "xoxb-env");
    db.notificationConfiguration.findUnique.mockResolvedValueOnce({
      leaveSlackChannelId: "G0DEVTEST",
      leaveSlackChannelName: "ooo-dev-test",
    });
    db.leaveExternalSync.findMany.mockResolvedValueOnce([syncRow({ channel: "SLACK" })]);
    db.leave.findMany.mockResolvedValueOnce([leaveRecord()]);

    await syncLeavesToExternalChannels({ since: earlier, now });

    expect(slack.postSlackMessage).toHaveBeenCalledWith(
      expect.objectContaining({ botToken: "xoxb-env", channelId: "G0DEVTEST" }),
      expect.anything(),
    );
    vi.unstubAllEnvs();
  });

  it("does nothing while Slack has a token but no chosen channel", async () => {
    vi.stubEnv("LEAVE_SYNC_GOOGLE_SERVICE_ACCOUNT_KEY", "");
    vi.stubEnv("LEAVE_SYNC_SLACK_BOT_TOKEN", "xoxb-env");
    db.notificationConfiguration.findUnique.mockResolvedValueOnce(null);

    await expect(syncLeavesToExternalChannels({ since: earlier, now })).resolves.toMatchObject({
      enqueued: 0,
      processed: 0,
    });
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
    expect(slack.postSlackMessage).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("skips the tick without throwing when the settings cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.notificationConfiguration.findUnique.mockRejectedValueOnce(new Error("db blip"));

    await expect(syncLeavesToExternalChannels({ since: earlier, now })).resolves.toMatchObject({
      enqueued: 0,
      processed: 0,
    });
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
  });
});
