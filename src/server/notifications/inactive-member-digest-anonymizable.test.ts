import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  publicHoliday: { findMany: vi.fn() },
  jobRun: { findUnique: vi.fn(), create: vi.fn() },
  member: { findMany: vi.fn() },
}));
const enqueueNotification = vi.hoisted(() => vi.fn());
const listInactiveMembers = vi.hoisted(() => vi.fn());
const listMembersDueForAnonymization = vi.hoisted(() => vi.fn());

vi.mock("@/src/server/db/client", () => ({ prisma: db }));
vi.mock("@/src/server/leave/transferred-workdays", () => ({ listTransferredDays: async () => [] }));
vi.mock("@/src/server/users/inactive-members", () => ({ listInactiveMembers }));
vi.mock("@/src/server/users/anonymization-due", () => ({ listMembersDueForAnonymization }));
vi.mock("./delivery", () => ({ enqueueNotification }));

import { buildPseudonym, scrubJson } from "@/src/server/users/personal-data-scrub";
import type { NotificationRuleValue } from "./configuration";
import { buildNotificationContent } from "./content";
import { projectInactiveMemberDigest } from "./inactive-member-digest";

const inactive = (overrides: Record<string, unknown> = {}) => ({
  id: "i1",
  name: "Nagy Béla",
  lastEntryDate: "2033-11-14",
  lastProjectName: "Acme",
  addedOn: "2030-01-02",
  months: 13,
  openSchedule: false,
  openTimesheets: 0,
  snoozedUntil: null,
  ...overrides,
});
const due = {
  id: "d1",
  name: "Kiss Anna",
  email: "anna@example.com",
  lastRecord: { date: "2026-03-14", kind: "hours" },
  archivedOn: "2027-05-10",
  retentionEndsOn: "2034-12-31",
  snoozedUntil: null as string | null,
};

/** 9:00 in Budapest on the first workday of January 2035, a Monday. */
const run = () =>
  projectInactiveMemberDigest({
    now: new Date("2035-01-01T08:00:00.000Z"),
    companyTimezone: "Europe/Budapest",
    rule: { emailEnabled: true, inAppEnabled: true } as NotificationRuleValue,
  });
const sentMetadata = () => enqueueNotification.mock.calls[0]?.[0].metadata;

beforeEach(() => {
  vi.resetAllMocks();
  db.publicHoliday.findMany.mockResolvedValue([]);
  db.jobRun.findUnique.mockResolvedValue(null);
  db.member.findMany.mockResolvedValue([{ id: "admin", email: "admin@example.com", locale: "hu" }]);
  listInactiveMembers.mockResolvedValue([]);
  listMembersDueForAnonymization.mockResolvedValue([]);
});

describe("projectInactiveMemberDigest with members to anonymize", () => {
  it("sends nothing when both lists are empty, a snoozed member included", async () => {
    listInactiveMembers.mockResolvedValue([inactive({ snoozedUntil: "2035-06-01" })]);
    listMembersDueForAnonymization.mockResolvedValue([{ ...due, snoozedUntil: "2035-06-01" }]);
    await expect(run()).resolves.toBe(0);
    expect(enqueueNotification).not.toHaveBeenCalled();
    expect(db.jobRun.create).toHaveBeenCalledOnce();
  });

  it("is sent for members to anonymize alone", async () => {
    listMembersDueForAnonymization.mockResolvedValue([due]);
    await expect(run()).resolves.toBe(1);
    expect(listMembersDueForAnonymization).toHaveBeenCalledWith({ today: "2035-01-01" });
    expect(sentMetadata()).toEqual({
      total: 0,
      rows: [],
      anonymizable: {
        total: 1,
        rows: [
          {
            memberId: "d1",
            memberName: "Kiss Anna",
            lastRecordDate: "2026-03-14",
            archivedOn: "2027-05-10",
            retentionEndsOn: "2034-12-31",
          },
        ],
      },
    });
  });

  it("puts both groups in one notification", async () => {
    listInactiveMembers.mockResolvedValue([inactive()]);
    listMembersDueForAnonymization.mockResolvedValue([due]);
    await run();
    expect(enqueueNotification).toHaveBeenCalledOnce();
    expect(sentMetadata()).toMatchObject({ total: 1, anonymizable: { total: 1 } });
  });

  it("stores rows whose name a later anonymization replaces", async () => {
    listInactiveMembers.mockResolvedValue([inactive()]);
    // One word, which only the row's id ties to the person.
    listMembersDueForAnonymization.mockResolvedValue([{ ...due, name: "Panni" }]);
    await run();
    const scrubbed = scrubJson(sentMetadata(), {
      memberId: "d1",
      emails: [due.email],
      names: ["Kiss Anna"],
      pseudonym: buildPseudonym(7),
    });
    expect(scrubbed).toMatchObject({
      rows: [{ memberName: "Nagy Béla" }],
      anonymizable: { rows: [{ memberId: "d1", memberName: "Volt munkatárs #7" }] },
    });
    const { body } = buildNotificationContent(
      "INACTIVE_MEMBERS_DIGEST",
      "hu",
      scrubbed as Record<string, unknown>,
    );
    expect(body).toContain("• Volt munkatárs #7: utolsó adat");
    expect(body).not.toContain("Panni");
  });
});
