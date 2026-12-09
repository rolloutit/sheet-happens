import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The weekly lock on the write paths. `time-lock.test.ts` covers the deadline arithmetic; this file
 * covers that every path asks it, through the same mocked transaction the future-date guard uses.
 */
const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(async () => []),
  leave: { findMany: vi.fn(async () => []) },
  periodLock: { findFirst: vi.fn(async () => null) },
  timeReopening: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  member: { findUnique: vi.fn(async () => ({ timezone: "Europe/Budapest" })) },
  projectAssignment: {
    findFirst: vi.fn(async () => ({
      id: "assignment-1",
      projectId: "project-1",
      trackingMode: null,
      member: { defaultTrackingMode: "TRACKED" },
      project: { id: "project-1" },
    })),
    findUnique: vi.fn(async () => ({
      id: "assignment-1",
      projectId: "project-1",
      trackingMode: null,
      member: { defaultTrackingMode: "TRACKED" },
      project: { id: "project-1" },
    })),
  },
  timeEntry: {
    findUnique: vi.fn(),
    findMany: vi.fn(async (): Promise<unknown[]> => []),
    aggregate: vi.fn(async () => ({ _sum: { durationMinutes: 0 } })),
    create: vi.fn(async () => ({ id: "created-1" })),
    update: vi.fn(async () => ({ id: "entry-1" })),
    count: vi.fn(async () => 0),
  },
  runningTimer: {
    findUnique: vi.fn(),
    delete: vi.fn(async () => ({ id: "timer-1" })),
  },
  inactiveProjectWeek: {
    deleteMany: vi.fn(async () => ({ count: 0 })),
    upsert: vi.fn(async () => ({ id: "inactive-1" })),
  },
  auditLog: { create: vi.fn(async () => ({ id: "audit-1" })) },
}));

vi.mock("@/src/server/db/client", () => ({
  prisma: { ...tx, $transaction: (callback: (client: typeof tx) => unknown) => callback(tx) },
}));

const {
  createTimeEntry,
  deleteTimeEntry,
  duplicatePreviousWeek,
  markInactiveProjectWeek,
  stopRunningTimer,
  updateTimeEntry,
} = await import("./time-entries");

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

/** Wednesday 10 February 2027, 11:00 Budapest: everything up to Sunday 7 February is closed. */
const NOW = new Date("2027-02-10T10:00:00.000Z");
const base = { memberId: "member-1", actorMemberId: "member-1" };

function storedEntry(localDate: string) {
  return {
    id: "entry-1",
    memberId: "member-1",
    projectId: "project-1",
    projectAssignmentId: "assignment-1",
    localDate: day(localDate),
    durationMinutes: 60,
    description: "Work",
    timezone: "Europe/Budapest",
    startedAt: null,
    endedAt: null,
    source: "FORM",
    lockedByTimesheetRevisionId: null,
    deletedAt: null,
  };
}

beforeAll(() => {
  vi.stubEnv("TIME_LOCK_STARTS_AT", "2027-01-04T23:00:00.000Z");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.clearAllMocks();
  tx.timeReopening.findMany.mockResolvedValue([]);
});

describe("the weekly lock on time entries", () => {
  it("refuses a new entry in a closed week", async () => {
    await expect(
      createTimeEntry({
        ...base,
        projectId: "project-1",
        localDate: day("2027-02-05"),
        durationMinutes: 60,
        description: "Late",
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "DATE_CLOSED" });
    expect(tx.timeEntry.create).not.toHaveBeenCalled();
  });

  it("accepts it in the open week without reading reopenings", async () => {
    await expect(
      createTimeEntry({
        ...base,
        projectId: "project-1",
        localDate: day("2027-02-08"),
        durationMinutes: 60,
        description: "On time",
        now: NOW,
      }),
    ).resolves.toEqual({ id: "created-1" });
    expect(tx.timeReopening.findMany).not.toHaveBeenCalled();
  });

  it("accepts it in a closed week while an admin reopening is live", async () => {
    tx.timeReopening.findMany.mockResolvedValue([
      {
        fromDate: day("2027-02-01"),
        toDate: day("2027-02-07"),
        openedAt: new Date("2027-02-10T09:00:00.000Z"),
        closesAt: new Date("2027-02-11T09:00:00.000Z"),
      },
    ]);

    await expect(
      createTimeEntry({
        ...base,
        projectId: "project-1",
        localDate: day("2027-02-05"),
        durationMinutes: 60,
        description: "Correction",
        now: NOW,
      }),
    ).resolves.toEqual({ id: "created-1" });
  });

  it("refuses moving an entry out of a closed week, and into one", async () => {
    tx.timeEntry.findUnique.mockResolvedValue(storedEntry("2027-02-05"));
    await expect(
      updateTimeEntry({ ...base, timeEntryId: "entry-1", localDate: day("2027-02-08"), now: NOW }),
    ).rejects.toMatchObject({ code: "DATE_CLOSED" });

    tx.timeEntry.findUnique.mockResolvedValue(storedEntry("2027-02-08"));
    await expect(
      updateTimeEntry({ ...base, timeEntryId: "entry-1", localDate: day("2027-02-05"), now: NOW }),
    ).rejects.toMatchObject({ code: "DATE_CLOSED" });
    expect(tx.timeEntry.update).not.toHaveBeenCalled();
  });

  it("refuses deleting an entry in a closed week", async () => {
    tx.timeEntry.findUnique.mockResolvedValue(storedEntry("2027-02-05"));
    await expect(
      deleteTimeEntry({ ...base, timeEntryId: "entry-1", now: NOW }),
    ).rejects.toMatchObject({ code: "DATE_CLOSED" });
  });

  it("refuses an inactive-week marker on a closed week", async () => {
    await expect(
      markInactiveProjectWeek({
        ...base,
        projectId: "project-1",
        weekStartDate: day("2027-02-01"),
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "DATE_CLOSED" });
  });

  it("skips closed days when duplicating last week, like future and leave days", async () => {
    tx.timeEntry.findMany.mockResolvedValueOnce([
      { ...storedEntry("2027-01-29"), createdAt: new Date() },
    ]);

    await expect(
      duplicatePreviousWeek({ ...base, weekStartDate: day("2027-02-01") }, { now: NOW }),
    ).resolves.toMatchObject({ createdCount: 0, skippedCount: 1 });
    expect(tx.timeEntry.create).not.toHaveBeenCalled();
  });
});

describe("a timer running past its week's deadline", () => {
  /* The deadline is Tuesday 00:00 and the timer's day is at the latest the Sunday before, so a
     timer still running at the deadline is always over the 24-hour daily cap: it is discarded, as
     an over-long timer always has been, and the audit row records that the deadline stopped it. */
  it("stops at the deadline and, being over a day long, is discarded", async () => {
    tx.runningTimer.findUnique.mockResolvedValue({
      id: "timer-1",
      memberId: "member-1",
      projectId: "project-1",
      projectAssignmentId: "assignment-1",
      description: "Forgot it",
      startedAt: new Date("2027-02-08T22:00:00.000Z"), // Monday 23:00 Budapest of the 8th week
      timezone: "Europe/Budapest",
    });

    await stopRunningTimer({
      ...base,
      now: new Date("2027-02-16T08:00:00.000Z"), // the next Tuesday morning
    });

    expect(tx.timeEntry.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "running_timer.discarded_daily_limit",
          after: expect.objectContaining({ stoppedAtCutoff: true }),
        }),
      }),
    );
  });

  it("leaves a timer of the open week alone", async () => {
    tx.runningTimer.findUnique.mockResolvedValue({
      id: "timer-1",
      memberId: "member-1",
      projectId: "project-1",
      projectAssignmentId: "assignment-1",
      description: "Monday work",
      startedAt: new Date("2027-02-15T08:00:00.000Z"), // Monday 09:00 Budapest
      timezone: "Europe/Budapest",
    });

    await stopRunningTimer({ ...base, now: new Date("2027-02-15T16:00:00.000Z") });

    expect(tx.timeEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          localDate: day("2027-02-15"),
          endedAt: new Date("2027-02-15T16:00:00.000Z"),
          durationMinutes: 8 * 60,
        }),
      }),
    );
  });
});
