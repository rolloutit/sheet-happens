// @vitest-environment node
/**
 * The person page over the whole seeded company, on a real Postgres. Runs with `pnpm test:db`.
 *
 * It changes nothing, which is also what it proves: a page that is only looked at must not write,
 * an audit entry least of all.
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
      const isGone = member.deletedAt || member.status === "DELETED" || member.anonymizedAt;
      if (isGone) {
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

  it("finds nobody by an id that is not a member's", async () => {
    for (const id of ["nonsense", "00000000-0000-4000-8000-000000000000"]) {
      expect(await getPersonOverviewForAdmin(id, { today })).toBeNull();
    }
  });
});
