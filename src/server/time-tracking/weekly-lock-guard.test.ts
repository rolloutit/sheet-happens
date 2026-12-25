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
  member: {
    findUnique: vi.fn(async () => ({ timezone: "Europe/Budapest", role: "MEMBER" })),
  },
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
  restoreTimeEntry,
  stopRunningTimer,
  unmarkInactiveProjectWeek,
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
    billable: false,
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

describe("an admin in a closed week", () => {
  const asAdmin = { timezone: "Europe/Budapest", role: "ADMIN" };

  beforeEach(() => {
    tx.member.findUnique.mockResolvedValue(asAdmin);
  });

  afterAll(() => {
    tx.member.findUnique.mockResolvedValue({ timezone: "Europe/Budapest", role: "MEMBER" });
  });

  it("logs a new entry", async () => {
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

  it("moves, deletes and restores an entry", async () => {
    tx.timeEntry.findUnique.mockResolvedValue(storedEntry("2027-02-05"));
    await updateTimeEntry({
      ...base,
      timeEntryId: "entry-1",
      localDate: day("2027-02-04"),
      now: NOW,
    });
    // Moving it says nothing about billing, so the entry stays not billable.
    expect(tx.timeEntry.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ billable: false }) }),
    );
    await deleteTimeEntry({ ...base, timeEntryId: "entry-1", now: NOW });
    expect(tx.timeEntry.update).toHaveBeenCalledTimes(2);

    tx.timeEntry.findUnique.mockResolvedValue({
      ...storedEntry("2027-02-05"),
      deletedAt: new Date("2027-02-10T09:59:00.000Z"),
    });
    await restoreTimeEntry({ ...base, timeEntryId: "entry-1", now: NOW });
    expect(tx.timeEntry.update).toHaveBeenCalledTimes(3);
  });

  it("marks and unmarks an inactive week", async () => {
    const week = { ...base, projectId: "project-1", weekStartDate: day("2027-02-01"), now: NOW };
    await markInactiveProjectWeek(week);
    expect(tx.inactiveProjectWeek.upsert).toHaveBeenCalled();
    await unmarkInactiveProjectWeek(week);
    expect(tx.inactiveProjectWeek.deleteMany).toHaveBeenCalled();
  });

  it("copies onto a closed day", async () => {
    tx.timeEntry.findMany.mockResolvedValueOnce([
      { ...storedEntry("2027-01-29"), createdAt: new Date() },
    ]);
    await expect(
      duplicatePreviousWeek({ ...base, weekStartDate: day("2027-02-01") }, { now: NOW }),
    ).resolves.toMatchObject({ createdCount: 1, skippedCount: 0 });
  });

  it("is still held by the month of a submitted timesheet", async () => {
    tx.periodLock.findFirst.mockResolvedValueOnce({ id: "lock-1" } as never);
    await expect(
      createTimeEntry({
        ...base,
        projectId: "project-1",
        localDate: day("2027-02-05"),
        durationMinutes: 60,
        description: "Correction",
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "PERIOD_LOCKED" });
  });
});

describe("a timer running past its week's deadline", () => {
  /* The deadline is Tuesday 00:00 and the timer's day is at the latest the Sunday before, so a
     timer still running at the deadline has always run for more than a day. Its hours are kept:
     one entry per local day, each within the 24-hour daily cap. */
  const lateTimer = {
    id: "timer-1",
    memberId: "member-1",
    projectId: "project-1",
    projectAssignmentId: "assignment-1",
    description: "Late shift",
    billable: false,
    startedAt: new Date("2027-02-14T21:00:00.000Z"), // Sunday 22:00 Budapest
    timezone: "Europe/Budapest",
  };

  it("stops at the deadline and keeps the hours, one entry per day", async () => {
    tx.runningTimer.findUnique.mockResolvedValue(lateTimer);

    await expect(
      stopRunningTimer({ ...base, now: new Date("2027-02-16T08:00:00.000Z") }),
    ).resolves.toMatchObject({ saved: true });

    expect(tx.timeEntry.create).toHaveBeenCalledTimes(2);
    expect(tx.timeEntry.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          localDate: day("2027-02-14"),
          startedAt: new Date("2027-02-14T21:00:00.000Z"),
          endedAt: new Date("2027-02-14T23:00:00.000Z"),
          durationMinutes: 120,
          billable: false,
        }),
      }),
    );
    expect(tx.timeEntry.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          localDate: day("2027-02-15"),
          endedAt: new Date("2027-02-15T23:00:00.000Z"),
          durationMinutes: 24 * 60,
          billable: false,
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "running_timer.stopped",
          after: expect.objectContaining({ stoppedAtCutoff: true, skipped: [] }),
        }),
      }),
    );
  });

  it("trims a day to the room left under the daily cap", async () => {
    tx.runningTimer.findUnique.mockResolvedValue(lateTimer);
    tx.timeEntry.aggregate
      .mockResolvedValueOnce({ _sum: { durationMinutes: 0 } })
      .mockResolvedValueOnce({ _sum: { durationMinutes: 1400 } });

    await stopRunningTimer({ ...base, now: new Date("2027-02-16T08:00:00.000Z") });

    expect(tx.timeEntry.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          localDate: day("2027-02-15"),
          startedAt: new Date("2027-02-14T23:00:00.000Z"),
          endedAt: new Date("2027-02-14T23:40:00.000Z"),
          durationMinutes: 40,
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

describe("moving an entry to another day", () => {
  it("carries the clock time and keeps the exact length", async () => {
    tx.timeEntry.findUnique.mockResolvedValue({
      ...storedEntry("2027-02-08"),
      // A stopped timer: 09:00:40 to 10:00:20 in Budapest, logged as 60 minutes.
      startedAt: new Date("2027-02-08T08:00:40.000Z"),
      endedAt: new Date("2027-02-08T09:00:20.000Z"),
    });

    await updateTimeEntry({
      ...base,
      timeEntryId: "entry-1",
      localDate: day("2027-02-09"),
      now: NOW,
    });

    expect(tx.timeEntry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          localDate: day("2027-02-09"),
          durationMinutes: 60,
          startedAt: new Date("2027-02-09T08:00:40.000Z"),
          endedAt: new Date("2027-02-09T09:00:20.000Z"),
        }),
      }),
    );
  });

  it("keeps the clock time across a daylight-saving switch", async () => {
    // Clocks go forward on 28 March 2027 in Budapest: 09:00 is 08:00Z before and 07:00Z after.
    const now = new Date("2027-03-30T10:00:00.000Z");
    tx.timeReopening.findMany.mockResolvedValue([
      {
        fromDate: day("2027-03-22"),
        toDate: day("2027-03-28"),
        openedAt: new Date("2027-03-30T09:00:00.000Z"),
        closesAt: new Date("2027-03-31T09:00:00.000Z"),
      },
    ]);
    tx.timeEntry.findUnique.mockResolvedValue({
      ...storedEntry("2027-03-26"),
      startedAt: new Date("2027-03-26T08:00:00.000Z"),
      endedAt: new Date("2027-03-26T09:00:00.000Z"),
    });

    await updateTimeEntry({ ...base, timeEntryId: "entry-1", localDate: day("2027-03-29"), now });

    expect(tx.timeEntry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          startedAt: new Date("2027-03-29T07:00:00.000Z"),
          endedAt: new Date("2027-03-29T08:00:00.000Z"),
        }),
      }),
    );
  });
});
