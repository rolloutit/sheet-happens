import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  publicHoliday: { findMany: vi.fn() },
  jobRun: { findUnique: vi.fn(), create: vi.fn() },
  member: { findMany: vi.fn() },
}));
const listInactiveMembers = vi.hoisted(() => vi.fn());
const enqueueNotification = vi.hoisted(() => vi.fn());

vi.mock("@/src/server/db/client", () => ({ prisma: db }));
vi.mock("@/src/server/leave/transferred-workdays", () => ({ listTransferredDays: async () => [] }));
vi.mock("@/src/server/users/inactive-members", () => ({ listInactiveMembers }));
vi.mock("@/src/server/users/anonymization-due", () => ({
  listMembersDueForAnonymization: async () => [],
}));
vi.mock("./delivery", () => ({ enqueueNotification }));

import { INACTIVE_DIGEST_ROWS, projectInactiveMemberDigest } from "./inactive-member-digest";

const rule = { type: "INACTIVE_MEMBERS_DIGEST" as const, emailEnabled: true, inAppEnabled: true };
const member = (id: string, snoozedUntil: string | null = null) => ({
  id,
  name: `Member ${id}`,
  lastEntryDate: "2025-11-14",
  lastProjectName: "Acme",
  addedOn: "2024-01-10",
  months: 13,
  openSchedule: false,
  openTimesheets: 1,
  snoozedUntil,
});
// 09:30 in Budapest on Monday 4 January 2027, the first workday after New Year's Day.
const run = (overrides: Partial<Parameters<typeof projectInactiveMemberDigest>[0]> = {}) =>
  projectInactiveMemberDigest({
    now: new Date("2027-01-04T08:30:00.000Z"),
    companyTimezone: "Europe/Budapest",
    rule,
    ...overrides,
  });

beforeEach(() => {
  vi.clearAllMocks();
  db.publicHoliday.findMany.mockResolvedValue([{ date: new Date("2027-01-01T00:00:00.000Z") }]);
  db.jobRun.findUnique.mockResolvedValue(null);
  db.member.findMany.mockResolvedValue([{ id: "admin", email: "a@example.com", locale: "hu" }]);
  listInactiveMembers.mockResolvedValue([member("m1"), member("m2", "2027-10-01")]);
});

describe("projectInactiveMemberDigest", () => {
  it("sends every admin one list without the snoozed members", async () => {
    await expect(run()).resolves.toBe(1);
    expect(enqueueNotification).toHaveBeenCalledTimes(1);
    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "INACTIVE_MEMBERS_DIGEST",
        idempotencyKey: "inactive-members:2027-01:admin",
        actionUrl: "/admin/people/inactive",
        metadata: {
          anonymizable: { total: 0, rows: [] },
          total: 1,
          rows: [
            expect.objectContaining({
              memberId: "m1",
              memberName: "Member m1",
              projectName: "Acme",
              lastEntryDate: "2025-11-14",
              openTimesheets: true,
            }),
          ],
        },
      }),
    );
    expect(db.jobRun.create.mock.calls[0]?.[0].data.idempotencyKey).toBe(
      "inactive-members:2027-01",
    );
  });

  it("runs once a month", async () => {
    db.jobRun.findUnique.mockResolvedValue({ id: "done" });
    await expect(run()).resolves.toBe(0);
    expect(listInactiveMembers).not.toHaveBeenCalled();
  });

  it("sends nothing, but marks the month, when nobody is waiting", async () => {
    listInactiveMembers.mockResolvedValue([member("m2", "2027-10-01")]);
    await expect(run()).resolves.toBe(0);
    expect(enqueueNotification).not.toHaveBeenCalled();
    expect(db.jobRun.create).toHaveBeenCalledTimes(1);
  });

  it("does nothing on another day or with both channels off", async () => {
    await run({ now: new Date("2027-01-05T08:30:00.000Z") });
    await run({ rule: { ...rule, emailEnabled: false, inAppEnabled: false } });
    expect(listInactiveMembers).not.toHaveBeenCalled();
    expect(db.jobRun.create).not.toHaveBeenCalled();
  });

  it("caps the lines and keeps the full count", async () => {
    listInactiveMembers.mockResolvedValue(
      Array.from({ length: INACTIVE_DIGEST_ROWS + 5 }, (_, index) => member(`m${index}`)),
    );
    await run();
    const { metadata } = enqueueNotification.mock.calls[0]?.[0];
    expect(metadata.total).toBe(INACTIVE_DIGEST_ROWS + 5);
    expect(metadata.rows).toHaveLength(INACTIVE_DIGEST_ROWS);
  });
});
