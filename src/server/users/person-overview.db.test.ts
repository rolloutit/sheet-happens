// @vitest-environment node
/**
 * The person page over the whole seeded company, on a real Postgres. Runs with `pnpm test:db`.
 *
 * The page changes nothing, which is also what this proves: looking must not write, an audit entry
 * least of all. The one archived member it needs is its own, and is removed again.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("@/src/server/auth/app-access", () => ({ requireAdminAppMemberForAction: vi.fn() }));

import { prisma } from "@/src/server/db/client";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";

import { getPersonOverviewForAdmin } from "./person-overview";

const today = getTodayIsoInTimezone("Europe/Budapest");

describe.runIf(process.env.RUN_DB_TESTS === "1")("the person page in Postgres", () => {
  afterAll(() => prisma.$disconnect());

  it("shows every member with their own records, and writes nothing", async () => {
    const auditBefore = await prisma.auditLog.count();
    const members = await prisma.member.findMany();
    expect(members.length).toBeGreaterThan(3);

    for (const member of members) {
      const overview = await getPersonOverviewForAdmin(member.id, { today });
      if (member.anonymizedAt) {
        expect(overview, member.email).toBeNull();
        continue;
      }

      expect(overview!.person.email).toBe(member.email);
      const [payslips, timesheets, assignments] = await Promise.all([
        prisma.payslip.findMany({ where: { employeeMemberId: member.id } }),
        prisma.timesheet.findMany({
          where: { contractorMemberId: member.id },
          include: { currentRevision: true },
        }),
        prisma.projectAssignment.findMany({ where: { memberId: member.id } }),
      ]);
      expect(overview!.payslips?.total ?? 0).toBe(payslips.length);
      expect(overview!.timesheets?.total ?? 0).toBe(timesheets.length);
      expect(overview!.projects.length).toBe(assignments.length);

      // The stored figures, whatever the entries say by now.
      for (const row of overview!.timesheets?.rows ?? []) {
        const stored = timesheets.find(({ id }) => id === row.id)!.currentRevision!;
        expect(row.totalMinutes).toBe(stored.totalMinutes);
        expect(Number(row.totalAmount)).toBe(Number(stored.totalAmount));
      }
    }

    expect(await prisma.auditLog.count()).toBe(auditBefore);
  });

  it("shows an archived member as they left", async () => {
    const deletedAt = new Date("2026-06-01T22:30:00.000Z");
    const member = await prisma.member.create({
      data: {
        ...{ email: "archived-person@example.com", displayName: "Régi Réka" },
        ...{ firstName: "Réka", lastName: "Régi", role: "MEMBER", currentProfile: "EMPLOYEE" },
        ...{ status: "DELETED", deletedAt, inactivatedAt: deletedAt },
        ...{ timezone: "Europe/Budapest", locale: "hu-HU" },
      },
    });
    try {
      const validFrom = new Date("2026-01-01");
      await prisma.memberDefaultRatePeriod.create({
        data: {
          ...{ memberId: member.id, createdByMemberId: member.id, validFrom },
          ...{ hourlyRate: "9000", currencyCode: "HUF" },
        },
      });
      await prisma.leave.create({
        data: {
          ...{ memberId: member.id, createdByMemberId: member.id, type: "VACATION" },
          ...{ startDate: new Date("2026-05-04"), endDate: new Date("2026-05-05") },
          note: "Esküvő",
        },
      });
      const overview = await getPersonOverviewForAdmin(member.id, { today });
      expect(overview).toMatchObject({
        person: { name: "Régi Réka", state: "locked", archivedOn: "2026-06-02" },
        ...{ schedule: null, attention: [] },
        pay: { current: { hourlyRate: "9000", currencyCode: "HUF" } },
        leave: { upcoming: [], past: [{ startDate: "2026-05-04", note: "Esküvő" }] },
      });
    } finally {
      await prisma.leave.deleteMany({ where: { memberId: member.id } });
      await prisma.memberDefaultRatePeriod.deleteMany({ where: { memberId: member.id } });
      await prisma.member.delete({ where: { id: member.id } });
    }
  });

  it("finds nobody by an id that is not a member's", async () => {
    for (const id of ["nonsense", "00000000-0000-4000-8000-000000000000"]) {
      expect(await getPersonOverviewForAdmin(id, { today })).toBeNull();
    }
  });
});
