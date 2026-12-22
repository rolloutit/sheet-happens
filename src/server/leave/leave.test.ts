import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(async () => []),
  $transaction: vi.fn(),
  member: { findFirst: vi.fn() },
  timeEntry: { findFirst: vi.fn() },
  runningTimer: { findUnique: vi.fn() },
  auditLog: { create: vi.fn() },
  document: { create: vi.fn(), update: vi.fn() },
  leave: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  transferredWorkday: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  publicHolidayYear: { findMany: vi.fn(async () => [{ year: 2026 }]) },
  // Everyone is full time since 2020, so workdays are Monday to Friday as before schedules.
  employmentSchedule: {
    findMany: vi.fn(async ({ where }: { where: { memberId: { in: string[] } } }) =>
      where.memberId.in.map((memberId) => ({
        id: `schedule-${memberId}`,
        memberId,
        preset: "FULL_40",
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
        validTo: null,
        needsReview: false,
      })),
    ),
  },
  leaveAllowance: { findMany: vi.fn(async () => []) },
  leaveBalanceStatement: { findMany: vi.fn(async () => []) },
  publicHoliday: {
    // Honours the range like the real query, so a lookup that misses the 23rd sees no holiday.
    findMany: vi.fn(async ({ where }: { where?: { date: { gte: Date; lte: Date } } }) =>
      [
        {
          date: new Date("2026-10-23T00:00:00.000Z"),
          localName: "Nemzeti ünnep",
          name: "National day",
        },
        // Christmas Eve is a public holiday from 2026 on, and the API lists it as one.
        {
          date: new Date("2026-12-24T00:00:00.000Z"),
          localName: "Szenteste",
          name: "Christmas Eve",
        },
        {
          date: new Date("2026-12-25T00:00:00.000Z"),
          localName: "Karácsony",
          name: "Christmas Day",
        },
        {
          date: new Date("2026-12-26T00:00:00.000Z"),
          localName: "Karácsony másnapja",
          name: "St. Stephen's Day",
        },
      ].filter(({ date }) => !where || (date >= where.date.gte && date <= where.date.lte)),
    ),
  },
}));

vi.mock("@/src/server/db/client", () => ({ prisma: db }));

const {
  buildLeaveAttachmentKey,
  cancelOwnLeave,
  createLeave,
  createLeaveForAdmin,
  getLeaveEarliestStartDate,
  listLeaveCalendar,
  deleteLeaveForAdmin,
  normalizeAdminLeaveFilters,
  updateLeaveForAdmin,
  uploadLeaveAttachment,
} = await import("./leave");

function record(overrides: Record<string, unknown>) {
  return {
    id: "leave-1",
    memberId: "member-own",
    type: "SICK",
    dayPart: "FULL",
    startDate: new Date("2026-10-21T00:00:00.000Z"),
    endDate: new Date("2026-10-27T00:00:00.000Z"),
    note: "Influenza",
    member: { displayName: "Kovács Dóra", email: "dora@example.com" },
    attachmentDocument: { originalFilename: "igazolas.pdf", deletedAt: null },
    ...overrides,
  };
}

beforeEach(() => {
  db.leave.findMany.mockResolvedValue([
    record({}),
    record({
      id: "leave-2",
      memberId: "member-other",
      member: { displayName: "Nagy Bence", email: "b@example.com" },
    }),
  ]);
});

describe("listLeaveCalendar", () => {
  it("shows colleagues only that someone is away, never why", async () => {
    const result = await listLeaveCalendar({
      month: "2026-10",
      viewer: { memberId: "member-own", isAdmin: false },
    });
    const [own, other] = result.items;

    expect(own).toMatchObject({
      kind: "sick",
      isOwn: true,
      note: "Influenza",
      attachment: { filename: "igazolas.pdf" },
    });
    expect(other).toMatchObject({ kind: "absent", isOwn: false, note: null, attachment: null });
  });

  it("shows an admin every detail", async () => {
    const result = await listLeaveCalendar({
      month: "2026-10",
      viewer: { memberId: "admin", isAdmin: true },
    });

    expect(result.items.map((item) => item.kind)).toEqual(["sick", "sick"]);
    expect(result.items[1]?.note).toBe("Influenza");
  });

  it("covers the whole calendar grid and skips holidays in the workday count", async () => {
    const result = await listLeaveCalendar({
      month: "2026-10",
      viewer: { memberId: "member-own", isAdmin: false },
    });

    expect(result.gridStart).toBe("2026-09-28");
    expect(result.gridEnd).toBe("2026-11-01");
    // 21, 22, 26, 27 October; the 23rd is a holiday and the 24th-25th a weekend.
    expect(result.items[0]?.workdays).toBe(4);
    expect(result.ownSummary).toEqual({ vacation: 0, sick: 4 });
  });

  it("counts only the part of a leave inside the month in the summary", async () => {
    db.leave.findMany.mockResolvedValue([
      record({
        type: "VACATION",
        startDate: new Date("2026-09-28T00:00:00.000Z"),
        endDate: new Date("2026-10-02T00:00:00.000Z"),
      }),
    ]);

    const result = await listLeaveCalendar({
      month: "2026-10",
      viewer: { memberId: "member-own", isAdmin: false },
    });

    expect(result.items[0]?.workdays).toBe(5);
    expect(result.ownSummary).toEqual({ vacation: 2, sick: 0 });
  });

  it("counts a leave running past the grid against the holidays of its whole range", async () => {
    db.leave.findMany.mockResolvedValue([
      record({
        startDate: new Date("2026-09-30T00:00:00.000Z"),
        endDate: new Date("2026-10-27T00:00:00.000Z"),
      }),
    ]);

    const result = await listLeaveCalendar({
      month: "2026-09",
      viewer: { memberId: "member-own", isAdmin: false },
    });

    // September's grid ends on 4 October, before the holiday on the 23rd.
    expect(result.gridEnd).toBe("2026-10-04");
    expect(result.holidays).toEqual([]);
    expect(result.items[0]?.workdays).toBe(19);
  });
});

describe("createLeave against the allowance", () => {
  const now = new Date("2027-01-01T08:00:00.000Z");
  // Monday 11 to Friday 15 January 2027: five workdays.
  const input = {
    memberId: "member-own",
    type: "VACATION" as const,
    startDate: "2027-01-11",
    endDate: "2027-01-15",
    dayPart: "FULL" as const,
    note: null,
  };

  beforeEach(() => {
    db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
    db.member.findFirst.mockResolvedValue({ id: "member-own", timezone: "Europe/Budapest" });
    db.publicHolidayYear.findMany.mockResolvedValue([{ year: 2026 }, { year: 2027 }]);
    db.leave.findMany.mockResolvedValue([]);
    db.leave.create.mockResolvedValue({ id: "leave-new" });
    db.timeEntry.findFirst.mockResolvedValue(null);
    db.runningTimer.findUnique.mockResolvedValue(null);
    db.$queryRaw.mockClear();
    db.leaveAllowance.findMany.mockClear();
    db.leave.create.mockClear();
  });

  it("reads the allowance only after taking the member lock, then writes", async () => {
    db.leaveAllowance.findMany.mockResolvedValueOnce([{ year: 2027, halfDays: 40 }] as never);

    await createLeave(input, { now });

    const lock = db.$queryRaw.mock.invocationCallOrder[0]!;
    const allowance = db.leaveAllowance.findMany.mock.invocationCallOrder[0]!;
    const write = db.leave.create.mock.invocationCallOrder[0]!;
    expect(lock).toBeLessThan(allowance);
    expect(allowance).toBeLessThan(write);
  });

  it("refuses an employee going over and writes nothing", async () => {
    db.leaveAllowance.findMany.mockResolvedValueOnce([{ year: 2027, halfDays: 8 }] as never);

    await expect(createLeave(input, { now })).rejects.toMatchObject({
      code: "OVER_ALLOWANCE",
      overages: [{ year: 2027, halfDays: 2 }],
    });
    expect(db.leave.create).not.toHaveBeenCalled();
  });

  it("counts what is already booked, so a second request cannot fit in the same days", async () => {
    db.leaveAllowance.findMany.mockResolvedValueOnce([{ year: 2027, halfDays: 10 }] as never);
    // The first tab's leave committed before this one took the lock.
    db.leave.findMany.mockResolvedValue([
      {
        startDate: new Date("2027-02-01T00:00:00.000Z"),
        endDate: new Date("2027-02-01T00:00:00.000Z"),
        dayPart: "FULL",
      },
    ]);

    await expect(createLeave(input, { now })).rejects.toMatchObject({
      code: "OVER_ALLOWANCE",
      overages: [{ year: 2027, halfDays: 2 }],
    });
    expect(db.leave.create).not.toHaveBeenCalled();
  });
});

describe("createLeave over logged time", () => {
  const now = new Date("2026-10-01T08:00:00.000Z");
  const input = {
    memberId: "member-own",
    type: "VACATION" as const,
    startDate: "2026-10-12",
    endDate: "2026-10-14",
    dayPart: "FULL" as const,
    note: null,
  };

  beforeEach(() => {
    db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
    db.member.findFirst.mockResolvedValue({ id: "member-own", timezone: "Europe/Budapest" });
    db.leave.findMany.mockResolvedValue([]);
    db.leave.create.mockResolvedValue({ id: "leave-new" });
    db.timeEntry.findFirst.mockReset();
    db.timeEntry.findFirst.mockResolvedValue(null);
    db.runningTimer.findUnique.mockResolvedValue(null);
  });

  it("refuses a full-day leave over days that already have time", async () => {
    db.timeEntry.findFirst.mockResolvedValue({ id: "entry-1" });

    await expect(createLeave(input, { now })).rejects.toMatchObject({
      code: "TIME_ENTRIES_ON_DAYS",
    });
    expect(db.timeEntry.findFirst).toHaveBeenCalledWith({
      where: {
        memberId: "member-own",
        deletedAt: null,
        source: { not: "DECLARED" },
        localDate: {
          gte: new Date("2026-10-12T00:00:00.000Z"),
          lte: new Date("2026-10-14T00:00:00.000Z"),
        },
      },
      select: { id: true },
    });
    expect(db.leave.create).not.toHaveBeenCalled();
  });

  it("refuses a full-day leave over the day a running timer started", async () => {
    db.runningTimer.findUnique.mockResolvedValue({
      // 00:30 on 13 October in Budapest, still the 12th in UTC.
      startedAt: new Date("2026-10-12T22:30:00.000Z"),
      timezone: "Europe/Budapest",
    });

    await expect(
      createLeave({ ...input, startDate: "2026-10-13", endDate: "2026-10-13" }, { now }),
    ).rejects.toMatchObject({ code: "TIME_ENTRIES_ON_DAYS" });
    expect(db.leave.create).not.toHaveBeenCalled();
  });

  it("records a leave from yesterday, but not from the day before", async () => {
    // 08:00 UTC on 1 October is 10:00 in Budapest, so yesterday is 30 September.
    await expect(
      createLeave({ ...input, startDate: "2026-09-30", endDate: "2026-09-30" }, { now }),
    ).resolves.toMatchObject({ leaveId: "leave-new" });

    await expect(
      createLeave({ ...input, startDate: "2026-09-29", endDate: "2026-09-30" }, { now }),
    ).rejects.toMatchObject({ code: "BEFORE_YESTERDAY" });
  });

  it("records past sick leave back to the first of last month, with its sick note", async () => {
    const sick = { ...input, type: "SICK" as const };
    const storage = {
      putObject: vi.fn(async ({ key }: { key: string }) => ({ bucket: "leave", key })),
      deleteObject: vi.fn(async () => undefined),
    };
    const file = {
      bytes: Buffer.from("%PDF-1.7\nexample"),
      originalFilename: "igazolas.pdf",
      contentType: "application/pdf",
      byteSize: 16,
    };
    db.document.create.mockResolvedValue({ id: "document-new" });

    // Today is 1 October in Budapest: September is still open, August is the admin's.
    await expect(
      createLeave({ ...sick, startDate: "2026-08-31", endDate: "2026-09-01" }, { now }),
    ).rejects.toMatchObject({ code: "BEFORE_PREVIOUS_MONTH" });
    await expect(
      createLeave({ ...sick, startDate: "2026-09-01", endDate: "2026-09-02" }, { now }),
    ).rejects.toMatchObject({ code: "SICK_NOTE_REQUIRED" });
    await expect(
      createLeave(
        { ...sick, startDate: "2026-09-01", endDate: "2026-09-02", file },
        { now, storage: storage as never },
      ),
    ).resolves.toMatchObject({ leaveId: "leave-new" });
  });

  it("records sick leave that is still running without its sick note", async () => {
    await expect(
      createLeave(
        { ...input, type: "SICK", startDate: "2026-09-28", endDate: "2026-10-01" },
        { now },
      ),
    ).resolves.toMatchObject({ leaveId: "leave-new" });
  });

  it("still refuses a past vacation before yesterday", async () => {
    await expect(
      createLeave({ ...input, startDate: "2026-09-01", endDate: "2026-09-02" }, { now }),
    ).rejects.toMatchObject({ code: "BEFORE_YESTERDAY" });
  });

  it("records a half day even when the day has time", async () => {
    db.timeEntry.findFirst.mockResolvedValue({ id: "entry-1" });

    await expect(
      createLeave({ ...input, endDate: "2026-10-12", dayPart: "MORNING" }, { now }),
    ).resolves.toMatchObject({ leaveId: "leave-new" });
    expect(db.timeEntry.findFirst).not.toHaveBeenCalled();
  });
});

describe("Christmas Eve as a public holiday", () => {
  const now = new Date("2026-12-02T08:00:00.000Z");

  beforeEach(() => {
    db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
    db.member.findFirst.mockResolvedValue({ id: "member-own", timezone: "Europe/Budapest" });
    db.leave.findMany.mockResolvedValue([]);
    db.leave.create.mockReset();
    db.leave.create.mockResolvedValue({ id: "leave-new" });
    db.timeEntry.findFirst.mockResolvedValue(null);
    db.runningTimer.findUnique.mockResolvedValue(null);
  });

  it("is shown on the December calendar and takes no leave day", async () => {
    db.leave.findMany.mockResolvedValue([
      record({
        type: "VACATION",
        startDate: new Date("2026-12-21T00:00:00.000Z"),
        endDate: new Date("2026-12-31T00:00:00.000Z"),
      }),
    ]);

    const result = await listLeaveCalendar({
      month: "2026-12",
      viewer: { memberId: "member-own", isAdmin: false },
    });

    expect(result.holidays).toContainEqual({
      date: "2026-12-24",
      localName: "Szenteste",
      name: "Christmas Eve",
    });
    // 21-23 and 28-31 December; the 24th-25th are holidays, the 26th-27th a weekend.
    expect(result.items[0]?.workdays).toBe(7);
    expect(result.ownSummary).toEqual({ vacation: 7, sick: 0 });
  });

  it("cannot be taken as leave on its own", async () => {
    await expect(
      createLeave(
        {
          memberId: "member-own",
          type: "VACATION",
          startDate: "2026-12-24",
          endDate: "2026-12-24",
          dayPart: "FULL",
          note: null,
        },
        { now },
      ),
    ).rejects.toMatchObject({ code: "NO_WORKDAYS" });
    expect(db.leave.create).not.toHaveBeenCalled();
  });
});

describe("createLeaveForAdmin", () => {
  const now = new Date("2026-10-01T08:00:00.000Z");
  const storage = {
    putObject: vi.fn(async ({ key }: { key: string }) => ({ bucket: "leave", key })),
    deleteObject: vi.fn(async () => undefined),
  };
  const input = {
    memberId: "member-own",
    actorMemberId: "member-admin",
    type: "VACATION" as const,
    startDate: "2026-09-14",
    endDate: "2026-09-15",
    dayPart: "FULL" as const,
    note: null,
  };

  beforeEach(() => {
    db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
    db.member.findFirst.mockResolvedValue({ id: "member-own", timezone: "Europe/Budapest" });
    db.leave.findMany.mockResolvedValue([]);
    db.leave.create.mockReset();
    db.leave.create.mockResolvedValue({ id: "leave-new" });
    db.document.create.mockReset();
    db.document.create.mockResolvedValue({ id: "document-new" });
    db.auditLog.create.mockReset();
    db.timeEntry.findFirst.mockReset();
    db.timeEntry.findFirst.mockResolvedValue(null);
    db.runningTimer.findUnique.mockResolvedValue(null);
  });

  it("records past sick leave without a sick note, which the employee cannot", async () => {
    const sick = { ...input, type: "SICK" as const };
    await expect(createLeave(sick, { now })).rejects.toMatchObject({
      code: "SICK_NOTE_REQUIRED",
    });
    await expect(createLeaveForAdmin(sick, { now })).resolves.toMatchObject({
      leaveId: "leave-new",
    });
  });

  it("records a leave before yesterday, which the employee cannot", async () => {
    await expect(createLeave(input, { now })).rejects.toMatchObject({
      code: "BEFORE_YESTERDAY",
    });

    await expect(createLeaveForAdmin(input, { now })).resolves.toEqual({
      leaveId: "leave-new",
      workdays: 2,
      warnings: [],
    });
  });

  it("records the admin as the author and the employee as the owner", async () => {
    await createLeaveForAdmin(input, { now });

    expect(db.leave.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          memberId: "member-own",
          createdByMemberId: "member-admin",
        }),
      }),
    );
    // The leave sync publishes from exactly this row: action, target type and the leave's id.
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorMemberId: "member-admin",
        action: "leave.created",
        targetType: "leave",
        targetId: "leave-new",
        after: expect.objectContaining({ memberId: "member-own", startDate: "2026-09-14" }),
      }),
    });
  });

  it("keeps a sick note with the employee and names the admin as its uploader", async () => {
    await createLeaveForAdmin(
      {
        ...input,
        type: "SICK",
        file: {
          bytes: Buffer.from("%PDF-1.7\nexample"),
          originalFilename: "igazolas.pdf",
          contentType: "application/pdf",
          byteSize: 16,
        },
      },
      { now, storage: storage as never },
    );

    expect(db.document.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ownerMemberId: "member-own",
        uploadedByMemberId: "member-admin",
      }),
      select: { id: true },
    });
  });

  it("refuses anyone who is not an active employee", async () => {
    db.member.findFirst.mockResolvedValue(null);

    await expect(createLeaveForAdmin(input, { now })).rejects.toMatchObject({
      code: "EMPLOYEE_REQUIRED",
    });
    expect(db.leave.create).not.toHaveBeenCalled();
  });

  it("still refuses an overlap and days with logged time", async () => {
    db.leave.findMany.mockResolvedValue([
      {
        startDate: new Date("2026-09-15T00:00:00.000Z"),
        endDate: new Date("2026-09-15T00:00:00.000Z"),
        dayPart: "FULL",
      },
    ]);
    await expect(createLeaveForAdmin(input, { now })).rejects.toMatchObject({ code: "OVERLAP" });

    db.leave.findMany.mockResolvedValue([]);
    db.timeEntry.findFirst.mockResolvedValue({ id: "entry-1" });
    await expect(createLeaveForAdmin(input, { now })).rejects.toMatchObject({
      code: "TIME_ENTRIES_ON_DAYS",
    });
    expect(db.leave.create).not.toHaveBeenCalled();
  });
});

describe("a sick note racing an admin edit", () => {
  const storage = {
    putObject: vi.fn(async ({ key }: { key: string }) => ({ bucket: "leave", key })),
    deleteObject: vi.fn(async () => undefined),
  };
  const file = {
    bytes: Buffer.from("%PDF-1.7\nexample"),
    originalFilename: "igazolas.pdf",
    contentType: "application/pdf",
    byteSize: 16,
  };

  beforeEach(() => {
    db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
    db.leave.findFirst.mockReset();
    db.leave.findMany.mockResolvedValue([]);
    db.leave.findUniqueOrThrow.mockResolvedValue({ attachmentDocument: null });
    db.document.create.mockResolvedValue({ id: "document-new" });
    db.timeEntry.findFirst.mockResolvedValue(null);
    db.runningTimer.findUnique.mockResolvedValue(null);
    storage.deleteObject.mockClear();
  });

  it("refuses the note when the leave became a vacation during the upload", async () => {
    db.leave.findFirst
      .mockResolvedValueOnce({ id: "leave-1", memberId: "member-own", type: "SICK" })
      .mockResolvedValueOnce({ id: "leave-1" });
    db.leave.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      uploadLeaveAttachment(
        { leaveId: "leave-1", viewer: { memberId: "member-own", isAdmin: false }, file },
        { storage: storage as never },
      ),
    ).rejects.toMatchObject({ code: "ATTACHMENT_SICK_ONLY" });
    expect(db.leave.updateMany).toHaveBeenCalledWith({
      where: { id: "leave-1", deletedAt: null, type: "SICK" },
      data: { attachmentDocumentId: "document-new" },
    });
    // The uploaded object is cleaned up rather than left behind as orphaned health data.
    expect(storage.deleteObject).toHaveBeenCalledOnce();
  });

  it("refuses the note when the leave was deleted during the upload", async () => {
    db.leave.findFirst
      .mockResolvedValueOnce({ id: "leave-1", memberId: "member-own", type: "SICK" })
      .mockResolvedValueOnce(null);
    db.leave.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      uploadLeaveAttachment(
        { leaveId: "leave-1", viewer: { memberId: "member-own", isAdmin: false }, file },
        { storage: storage as never },
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses a change to vacation when a note arrived after the check", async () => {
    db.leave.findFirst
      .mockResolvedValueOnce({ memberId: "member-own" })
      .mockResolvedValueOnce({
        id: "leave-1",
        memberId: "member-own",
        type: "SICK",
        startDate: new Date("2026-10-12T00:00:00.000Z"),
        endDate: new Date("2026-10-12T00:00:00.000Z"),
        dayPart: "FULL",
        note: null,
        attachmentDocumentId: null,
      })
      .mockResolvedValueOnce({ id: "leave-1" });
    db.leave.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      updateLeaveForAdmin({
        leaveId: "leave-1",
        actorMemberId: "admin",
        type: "VACATION",
        startDate: "2026-10-12",
        endDate: "2026-10-12",
        dayPart: "FULL",
        note: null,
      }),
    ).rejects.toMatchObject({ code: "SICK_NOTE_ATTACHED" });
    expect(db.leave.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "leave-1", deletedAt: null, attachmentDocumentId: null },
      }),
    );
  });
});

describe("deleteLeaveForAdmin", () => {
  const storage = { deleteObject: vi.fn(async () => undefined) };

  beforeEach(() => {
    db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
    db.leave.findFirst.mockReset();
    db.leave.findFirst.mockResolvedValue({
      id: "leave-1",
      memberId: "member-own",
      type: "SICK",
      startDate: new Date("2026-10-12T00:00:00.000Z"),
      endDate: new Date("2026-10-12T00:00:00.000Z"),
      dayPart: "FULL",
      note: null,
    });
    db.document.update.mockClear();
    storage.deleteObject.mockClear();
  });

  it("takes the sick note down with the leave", async () => {
    db.leave.update.mockResolvedValue({
      attachmentDocument: { id: "document-1", storageBucket: "leave", storageKey: "sick-notes/a" },
    });

    await deleteLeaveForAdmin(
      { leaveId: "leave-1", actorMemberId: "admin" },
      { storage: storage as never },
    );

    expect(db.document.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "document-1" },
        data: expect.objectContaining({ status: "DELETED", deletedByMemberId: "admin" }),
      }),
    );
    expect(storage.deleteObject).toHaveBeenCalledWith({ bucket: "leave", key: "sick-notes/a" });
    // The leave sync takes the calendar event and Slack post down from this row.
    expect(db.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "leave.deleted",
          targetType: "leave",
          targetId: "leave-1",
        }),
      }),
    );
  });

  it("touches no document when the leave had no note", async () => {
    db.leave.update.mockResolvedValue({ attachmentDocument: null });

    await deleteLeaveForAdmin(
      { leaveId: "leave-1", actorMemberId: "admin" },
      { storage: storage as never },
    );

    expect(db.document.update).not.toHaveBeenCalled();
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });
});

describe("cancelOwnLeave", () => {
  const storage = { deleteObject: vi.fn(async () => undefined) };
  const now = new Date("2026-10-13T10:00:00.000Z");

  beforeEach(() => {
    db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
    db.leave.findFirst.mockReset();
    db.leave.update.mockResolvedValue({ attachmentDocument: null });
    db.auditLog.create.mockClear();
  });

  function ownLeave(startDate: string) {
    return {
      id: "leave-1",
      memberId: "member-own",
      type: "VACATION",
      startDate: new Date(`${startDate}T00:00:00.000Z`),
      endDate: new Date(`${startDate}T00:00:00.000Z`),
      dayPart: "FULL",
      note: null,
      hrProcessedAt: null,
      member: { timezone: "Europe/Budapest" },
    };
  }

  it("cancels a leave starting yesterday, looking only at the employee's own leave", async () => {
    db.leave.findFirst.mockResolvedValue(ownLeave("2026-10-12"));

    await cancelOwnLeave(
      { leaveId: "leave-1", memberId: "member-own" },
      { storage: storage as never, now },
    );

    expect(db.leave.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "leave-1", deletedAt: null, memberId: "member-own" },
      }),
    );
    expect(db.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "leave.deleted",
          actorMemberId: "member-own",
          targetType: "leave",
          targetId: "leave-1",
        }),
      }),
    );
  });

  it("refuses a leave that started before yesterday", async () => {
    db.leave.findFirst.mockResolvedValue(ownLeave("2026-10-11"));

    await expect(
      cancelOwnLeave(
        { leaveId: "leave-1", memberId: "member-own" },
        { storage: storage as never, now },
      ),
    ).rejects.toMatchObject({ code: "CANCEL_TOO_LATE" });
    expect(db.leave.update).not.toHaveBeenCalled();
  });

  it("cancels sick leave as far back as it could be recorded: the first of last month", async () => {
    db.leave.findFirst.mockResolvedValue({ ...ownLeave("2026-09-01"), type: "SICK" });

    await cancelOwnLeave(
      { leaveId: "leave-1", memberId: "member-own" },
      { storage: storage as never, now },
    );
    expect(db.leave.update).toHaveBeenCalled();

    db.leave.update.mockClear();
    db.leave.findFirst.mockResolvedValue({ ...ownLeave("2026-08-31"), type: "SICK" });
    await expect(
      cancelOwnLeave(
        { leaveId: "leave-1", memberId: "member-own" },
        { storage: storage as never, now },
      ),
    ).rejects.toMatchObject({ code: "CANCEL_TOO_LATE" });
    expect(db.leave.update).not.toHaveBeenCalled();
  });
});

describe("updateLeaveForAdmin and the HR tick", () => {
  beforeEach(() => {
    db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
    db.leave.findFirst.mockReset();
    db.leave.findMany.mockResolvedValue([]);
    db.leave.updateMany.mockReset();
    db.leave.updateMany.mockResolvedValue({ count: 1 });
    db.timeEntry.findFirst.mockResolvedValue(null);
    db.runningTimer.findUnique.mockResolvedValue(null);
    db.auditLog.create.mockClear();
  });

  function registered() {
    return {
      id: "leave-1",
      memberId: "member-own",
      type: "VACATION",
      startDate: new Date("2026-10-12T00:00:00.000Z"),
      endDate: new Date("2026-10-13T00:00:00.000Z"),
      dayPart: "FULL",
      note: null,
      attachmentDocumentId: null,
      hrProcessedAt: new Date("2026-10-14T00:00:00.000Z"),
    };
  }
  const edit = {
    leaveId: "leave-1",
    actorMemberId: "admin",
    type: "VACATION" as const,
    startDate: "2026-10-12",
    endDate: "2026-10-13",
    dayPart: "FULL" as const,
    note: null,
  };

  it("clears the tick when the dates change and audits why", async () => {
    db.leave.findFirst
      .mockResolvedValueOnce({ memberId: "member-own" })
      .mockResolvedValueOnce(registered());

    await updateLeaveForAdmin({ ...edit, endDate: "2026-10-14" });

    expect(db.leave.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ hrProcessedAt: null, hrProcessedByMemberId: null }),
      }),
    );
    expect(db.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "leave.hr_reset",
          after: { memberId: "member-own", changedFields: ["endDate"] },
        }),
      }),
    );
    // The dispatcher needs the employee on the update row to tell them.
    expect(db.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "leave.updated",
          // The leave sync republishes the new dates from this row.
          targetType: "leave",
          targetId: "leave-1",
          before: expect.objectContaining({ memberId: "member-own" }),
          after: expect.objectContaining({ memberId: "member-own" }),
        }),
      }),
    );
  });

  it("keeps the tick when only the note changes", async () => {
    db.leave.findFirst
      .mockResolvedValueOnce({ memberId: "member-own" })
      .mockResolvedValueOnce(registered());

    await updateLeaveForAdmin({ ...edit, note: "Balaton" });

    expect(db.leave.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({ hrProcessedAt: null }),
      }),
    );
    expect(db.auditLog.create).toHaveBeenCalledTimes(1);
  });
});

describe("leave helpers", () => {
  it("starts the allowed range on the employee's yesterday", () => {
    // 23:30 UTC on 31 October is already 1 November in Budapest.
    expect(getLeaveEarliestStartDate("Europe/Budapest", new Date("2026-10-31T23:30:00.000Z"))).toBe(
      "2026-10-31",
    );
  });

  it("keeps the attachment key opaque and filename-safe", () => {
    expect(
      buildLeaveAttachmentKey({
        memberId: "m-1",
        leaveId: "l-1",
        originalFilename: "orvosi papír (1).jpg",
      }),
    ).toMatch(/^sick-notes\/m-1\/l-1\/.+-orvosi-pap-r--1-.jpg$/);
  });

  it("normalizes admin filters and drops anything unrecognised", () => {
    expect(
      normalizeAdminLeaveFilters({
        month: "2026-13",
        member: ["8f14e45f-ceea-467a-9575-12d4e1d0a1b2", "not-an-id"],
        type: ["sick", "holiday"],
        hr: "pending",
        page: "0",
      }),
    ).toEqual({
      month: null,
      memberIds: ["8f14e45f-ceea-467a-9575-12d4e1d0a1b2"],
      types: ["SICK"],
      hr: "pending",
      page: 1,
    });
  });

  it("defaults the admin HR filter to pending, and shows everything only when asked", () => {
    expect(normalizeAdminLeaveFilters({}).hr).toBe("pending");
    expect(normalizeAdminLeaveFilters({ hr: "junk" }).hr).toBe("pending");
    expect(normalizeAdminLeaveFilters({ hr: "all" }).hr).toBe("all");
    expect(normalizeAdminLeaveFilters({ hr: "processed" }).hr).toBe("processed");
  });
});
