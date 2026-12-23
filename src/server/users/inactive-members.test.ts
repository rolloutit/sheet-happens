import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  member: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  auditLog: { findMany: vi.fn(), create: vi.fn() },
}));
const softDeleteMember = vi.hoisted(() => vi.fn());

vi.mock("@/src/server/db/client", () => ({
  prisma: { ...db, $transaction: (work: (tx: typeof db) => unknown) => work(db) },
}));
const listMembersDueForAnonymization = vi.hoisted(() => vi.fn());
vi.mock("./anonymization-due", () => ({ listMembersDueForAnonymization }));
vi.mock("./lifecycle", () => ({ softDeleteMember, MemberLifecycleError: class extends Error {} }));

import {
  archiveInactiveMember,
  listInactiveMembers,
  monthsBetween,
  setInactivitySnooze,
  shiftMonths,
} from "./inactive-members";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const today = "2027-01-04";

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "m1",
  displayName: "Ann Kiss",
  email: "ann@example.com",
  currentProfile: "CONTRACTOR",
  status: "ACTIVE",
  createdAt: day("2024-01-10"),
  inactivitySnoozedUntil: null,
  inactivitySnoozedBy: null,
  timeEntries: [{ localDate: day("2025-11-14"), project: { name: "Acme" } }],
  employmentSchedules: [],
  _count: { timesheets: 0 },
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.member.findMany.mockResolvedValue([row()]);
  db.auditLog.findMany.mockResolvedValue([]);
});

describe("dates", () => {
  it("shifts by months and stays inside the month", () => {
    expect(shiftMonths("2027-01-04", -12)).toBe("2026-01-04");
    expect(shiftMonths("2028-02-29", -12)).toBe("2027-02-28");
    expect(shiftMonths("2026-12-31", 2)).toBe("2027-02-28");
  });

  it("counts whole months only", () => {
    expect(monthsBetween("2025-11-14", "2027-01-04")).toBe(13);
    expect(monthsBetween("2025-11-04", "2027-01-04")).toBe(14);
    expect(monthsBetween("2027-02-01", "2027-01-04")).toBe(0);
  });
});

describe("listInactiveMembers", () => {
  it("returns the last project and how long ago the last hours were", async () => {
    await expect(listInactiveMembers({ today })).resolves.toEqual([
      expect.objectContaining({
        name: "Ann Kiss",
        lastEntryDate: "2025-11-14",
        lastProjectName: "Acme",
        months: 13,
        openSchedule: false,
        openTimesheets: 0,
        snoozedUntil: null,
      }),
    ]);
  });

  it("counts from the day a member was added when they never logged hours", async () => {
    db.member.findMany.mockResolvedValue([row({ timeEntries: [] })]);
    const [member] = await listInactiveMembers({ today });
    expect(member).toMatchObject({ lastEntryDate: null, addedOn: "2024-01-10", months: 35 });
  });

  it("leaves out a member who was brought back within the year", async () => {
    db.auditLog.findMany.mockResolvedValue([{ targetId: "m1" }]);
    await expect(listInactiveMembers({ today })).resolves.toEqual([]);
  });

  it("reports a snooze only while it runs", async () => {
    const snooze = (until: string) =>
      row({ inactivitySnoozedUntil: day(until), inactivitySnoozedBy: { displayName: "Admin" } });
    db.member.findMany.mockResolvedValue([snooze("2027-01-05")]);
    expect((await listInactiveMembers({ today }))[0]).toMatchObject({
      snoozedUntil: "2027-01-05",
      snoozedByName: "Admin",
    });
    db.member.findMany.mockResolvedValue([snooze("2027-01-04")]);
    expect((await listInactiveMembers({ today }))[0]).toMatchObject({
      snoozedUntil: null,
      snoozedByName: null,
    });
  });
});

describe("archiveInactiveMember", () => {
  const input = { memberId: "m1", actorMemberId: "admin", today };

  it("archives a member with nothing left open", async () => {
    await archiveInactiveMember(input);
    expect(softDeleteMember).toHaveBeenCalledWith({ memberId: "m1", actorMemberId: "admin" });
  });

  it.each([
    ["notInactive", []],
    ["openSchedule", [row({ employmentSchedules: [{ id: "s1" }] })]],
    ["openTimesheets", [row({ _count: { timesheets: 2 } })]],
  ])("refuses with %s", async (code, members) => {
    db.member.findMany.mockResolvedValue(members);
    await expect(archiveInactiveMember(input)).rejects.toMatchObject({ code });
    expect(softDeleteMember).not.toHaveBeenCalled();
  });
});

describe("setInactivitySnooze", () => {
  const input = { memberId: "m1", actorMemberId: "admin", today };

  it("snoozes for a year and can be ended", async () => {
    db.member.findUnique.mockResolvedValue({
      id: "m1",
      displayName: "Ann Kiss",
      deletedAt: null,
      inactivitySnoozedUntil: null,
    });
    await expect(setInactivitySnooze({ ...input, snooze: true })).resolves.toEqual({
      name: "Ann Kiss",
      snoozedUntil: "2028-01-04",
    });
    expect(db.member.update).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: { inactivitySnoozedUntil: day("2028-01-04"), inactivitySnoozedByMemberId: "admin" },
    });

    await setInactivitySnooze({ ...input, snooze: false });
    expect(db.member.update).toHaveBeenLastCalledWith({
      where: { id: "m1" },
      data: { inactivitySnoozedUntil: null, inactivitySnoozedByMemberId: null },
    });
    expect(db.auditLog.create.mock.calls.map(([call]) => call.data.action)).toEqual([
      "member.inactivity_snoozed",
      "member.inactivity_snooze_ended",
    ]);
  });

  it("accepts an archived member only while they can be anonymized", async () => {
    db.member.findUnique.mockResolvedValue({
      id: "m1",
      displayName: "Ann Kiss",
      deletedAt: day("2020-01-01"),
      inactivitySnoozedUntil: null,
    });
    listMembersDueForAnonymization.mockResolvedValue([]);
    await expect(setInactivitySnooze({ ...input, snooze: true })).rejects.toMatchObject({
      code: "notInactive",
    });
    expect(db.member.update).not.toHaveBeenCalled();

    listMembersDueForAnonymization.mockResolvedValue([{ id: "m1" }]);
    await expect(setInactivitySnooze({ ...input, snooze: true })).resolves.toMatchObject({
      snoozedUntil: "2028-01-04",
    });
    expect(listMembersDueForAnonymization).toHaveBeenLastCalledWith({ today, memberId: "m1" });
  });
});
