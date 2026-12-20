import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LeaveSyncConfig } from "./config";

const db = vi.hoisted(() => ({
  $transaction: vi.fn(async (operations: Promise<unknown>[]) => Promise.all(operations)),
  auditLog: { findMany: vi.fn(), create: vi.fn(async () => ({})) },
  leave: { findMany: vi.fn() },
  jobRun: { findUnique: vi.fn(), create: vi.fn(async () => ({})) },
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
const slack = vi.hoisted(() => ({
  postSlackMessage: vi.fn(async () => "1797800000.000100"),
  updateSlackMessage: vi.fn(async () => undefined),
}));

vi.mock("@/src/server/db/client", () => ({ prisma: db }));
vi.mock("@/src/server/leave/holidays", () => ({
  getPublicHolidaysInRange: vi.fn(async () => [
    { date: "2027-01-06", localName: "Teszt", name: "Test holiday" },
  ]),
}));
vi.mock("./google-calendar", () => google);
vi.mock("./slack", () => slack);

const { enqueueChangedLeaves, processDueLeaveSyncs, syncLeavesToExternalChannels } =
  await import("./processor");

const now = new Date("2026-12-21T09:00:00.000Z");
const leaveId = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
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
    member: { email: "anna@example.com", displayName: "Eszter Anna", timezone: "Europe/Budapest" },
    ...overrides,
  };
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

beforeEach(() => {
  vi.clearAllMocks();
  db.leave.findMany.mockResolvedValue([leaveRecord()]);
  db.jobRun.findUnique.mockResolvedValue({ id: "done" });
});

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
    db.auditLog.findMany.mockResolvedValueOnce([{ action: "leave.created", targetId: leaveId }]);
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
    db.auditLog.findMany.mockResolvedValueOnce([{ action: "leave.updated", targetId: leaveId }]);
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
    db.jobRun.findUnique.mockResolvedValueOnce(null);
    db.auditLog.findMany.mockResolvedValueOnce([]);
    db.leave.findMany.mockResolvedValueOnce([{ id: "a" }, { id: "b" }]);
    db.leaveExternalSync.findMany.mockResolvedValueOnce([]);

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

  it("swallows a failure so the notifications in the same tick still run", async () => {
    db.auditLog.findMany.mockRejectedValueOnce(new Error("db down"));
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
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

describe("Slack", () => {
  it("posts a new leave with its workday count, skipping the holiday", async () => {
    await processOne(syncRow({ channel: "SLACK" }));
    expect(slack.postSlackMessage).toHaveBeenCalledWith(
      {
        botToken: "xoxb-test",
        channelId: "C0OOO",
        text: ":spiral_calendar_pad: *Eszter Anna* is out of office\nMon, Jan 4 – Fri, Jan 8, 2027 · 4 working days",
      },
      {},
    );
    expect(rowUpdate()).toMatchObject({ externalId: "1797800000.000100", externalTarget: "C0OOO" });
    expect(auditedAction()).toMatchObject({
      action: "leave.slack_posted",
      after: { channel: "slack", slackChannelId: "C0OOO", messageTs: "1797800000.000100" },
    });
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
    expect(rowUpdate()).toMatchObject({ status: "FAILED", attemptCount: 8 });
  });
});
