import { beforeEach, describe, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(async () => []),
  leave: { findMany: vi.fn(async () => []) },
  periodLock: { findFirst: vi.fn(async () => null) },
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
  },
  inactiveProjectWeek: { deleteMany: vi.fn(async () => ({ count: 0 })) },
  auditLog: { create: vi.fn(async () => ({ id: "audit-1" })) },
}));

vi.mock("@/src/server/db/client", () => ({
  prisma: { ...tx, $transaction: (callback: (client: typeof tx) => unknown) => callback(tx) },
}));

const { createTimeEntry, duplicatePreviousWeek, restoreTimeEntry, updateTimeEntry } =
  await import("./time-entries");

function dateOnly(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

/** Tuesday 10 November 2026, mid-morning in Budapest. Friday the 13th is in the same week. */
const NOW = new Date("2026-11-10T09:00:00.000Z");

const base = { memberId: "member-1", actorMemberId: "member-1" };

function storedEntry(localDate: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "entry-1",
    memberId: "member-1",
    projectId: "project-1",
    projectAssignmentId: "assignment-1",
    localDate: dateOnly(localDate),
    durationMinutes: 60,
    description: "Work",
    timezone: "Europe/Budapest",
    startedAt: null,
    endedAt: null,
    source: "FORM",
    lockedByTimesheetRevisionId: null,
    deletedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("time tracking on a future date", () => {
  it("refuses a new entry on a future day of the current week", async () => {
    await expect(
      createTimeEntry({
        ...base,
        projectId: "project-1",
        localDate: dateOnly("2026-11-13"),
        durationMinutes: 60,
        description: "Planned work",
        now: NOW,
      }),
    ).rejects.toMatchObject({
      code: "DATE_IN_FUTURE",
      message: "Time cannot be logged on a future date.",
    });

    expect(tx.timeEntry.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("refuses tomorrow and accepts today", async () => {
    await expect(
      createTimeEntry({
        ...base,
        projectId: "project-1",
        localDate: dateOnly("2026-11-11"),
        durationMinutes: 60,
        description: "Tomorrow",
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "DATE_IN_FUTURE" });

    await expect(
      createTimeEntry({
        ...base,
        projectId: "project-1",
        localDate: dateOnly("2026-11-10"),
        durationMinutes: 60,
        description: "Today",
        now: NOW,
      }),
    ).resolves.toEqual({ id: "created-1" });
  });

  it("reads today in the member's timezone, not in UTC", async () => {
    // 23:30 UTC on the 10th is already 00:30 on the 11th in Budapest.
    const lateEvening = new Date("2026-11-10T23:30:00.000Z");

    await expect(
      createTimeEntry({
        ...base,
        projectId: "project-1",
        localDate: dateOnly("2026-11-11"),
        durationMinutes: 30,
        description: "After midnight",
        now: lateEvening,
      }),
    ).resolves.toEqual({ id: "created-1" });

    tx.member.findUnique.mockResolvedValue({ timezone: "America/New_York" });

    await expect(
      createTimeEntry({
        ...base,
        projectId: "project-1",
        localDate: dateOnly("2026-11-11"),
        durationMinutes: 30,
        description: "Still the 10th in New York",
        now: lateEvening,
      }),
    ).rejects.toMatchObject({ code: "DATE_IN_FUTURE" });

    tx.member.findUnique.mockResolvedValue({ timezone: "Europe/Budapest" });
  });

  it("refuses moving an entry onto a future day", async () => {
    tx.timeEntry.findUnique.mockResolvedValue(storedEntry("2026-11-09"));

    await expect(
      updateTimeEntry({
        ...base,
        timeEntryId: "entry-1",
        localDate: dateOnly("2026-11-13"),
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "DATE_IN_FUTURE" });

    expect(tx.timeEntry.update).not.toHaveBeenCalled();
  });

  it("still lets an entry that is already future-dated be corrected in place", async () => {
    tx.timeEntry.findUnique.mockResolvedValue(storedEntry("2026-11-13"));

    await expect(
      updateTimeEntry({
        ...base,
        timeEntryId: "entry-1",
        durationMinutes: 90,
        description: "Corrected",
        now: NOW,
      }),
    ).resolves.toEqual({ id: "entry-1" });

    expect(tx.timeEntry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          localDate: dateOnly("2026-11-13"),
          durationMinutes: 90,
          description: "Corrected",
        }),
      }),
    );
  });

  it("lets a future-dated entry be moved back to today", async () => {
    tx.timeEntry.findUnique.mockResolvedValue(storedEntry("2026-11-13"));

    await expect(
      updateTimeEntry({
        ...base,
        timeEntryId: "entry-1",
        localDate: dateOnly("2026-11-10"),
        now: NOW,
      }),
    ).resolves.toEqual({ id: "entry-1" });
  });

  it("refuses restoring a deleted entry that sits on a future day", async () => {
    tx.timeEntry.findUnique.mockResolvedValue(
      storedEntry("2026-11-13", { deletedAt: new Date("2026-11-10T08:00:00.000Z") }),
    );

    await expect(
      restoreTimeEntry({ ...base, timeEntryId: "entry-1", now: NOW }),
    ).rejects.toMatchObject({ code: "DATE_IN_FUTURE" });

    expect(tx.timeEntry.update).not.toHaveBeenCalled();
  });

  it("skips future days when duplicating the previous week", async () => {
    const source = (id: string, localDate: string) => ({
      id,
      projectId: "project-1",
      projectAssignmentId: "assignment-1",
      localDate: dateOnly(localDate),
      durationMinutes: 60,
      description: id,
      startedAt: null,
      endedAt: null,
      timezone: "Europe/Budapest",
    });
    tx.timeEntry.findMany.mockImplementation(async (args?: unknown) =>
      (args as { where: { localDate: { in?: Date[] } } }).where.localDate.in
        ? []
        : [source("last-monday", "2026-11-02"), source("last-friday", "2026-11-06")],
    );

    const result = await duplicatePreviousWeek(
      { ...base, weekStartDate: dateOnly("2026-11-09") },
      { now: NOW },
    );

    // Monday the 9th is in the past and is copied; Friday the 13th is still ahead.
    expect(result).toMatchObject({ sourceCount: 2, createdCount: 1, skippedCount: 1 });
    expect(tx.timeEntry.create).toHaveBeenCalledTimes(1);
    expect(tx.timeEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ localDate: dateOnly("2026-11-09") }),
      }),
    );
  });
});
