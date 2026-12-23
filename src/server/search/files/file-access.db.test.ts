// @vitest-environment node
/**
 * Opening a file by its address, on a real Postgres: every member tries every other member's
 * payslip, sick note and hours proof. The search only links to pages, but an id can be guessed at or
 * passed on, so the files must hold on their own.
 *
 * Runs with `pnpm test:db`. The admin-only addresses are tried in `e2e/authenticated/member`.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

import type { ObjectStorage } from "@/src/server/storage/object-storage";

import { addFilesForEveryone, rolledBack, type Tx } from "./db-test-support";

const session = vi.hoisted(() => ({ memberId: "", tx: null as unknown }));

/** The code under test reads the shared client, so inside a test that client is the transaction. */
vi.mock("@/src/server/db/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/src/server/db/client")>();
  return {
    ...original,
    get prisma() {
      return (session.tx as typeof original.prisma | null) ?? original.prisma;
    },
  };
});
vi.mock("@/src/server/auth/app-access", () => ({
  requireActiveAppMember: async () => ({ member: { id: session.memberId } }),
}));
vi.mock("@/src/server/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/storage")>()),
  getObjectStorage: () => storage,
}));

const storage = {
  getSignedReadUrl: async ({ key }: { key: string }) => `signed:${key}`,
  getObject: async ({ key }: { key: string }) => ({ body: Buffer.from(key) }),
} as unknown as ObjectStorage;

const { prisma } = await import("@/src/server/db/client");
const { createPayslipReadUrl } = await import("@/src/server/payslips/payslips");
const { createLeaveAttachmentReadUrl } = await import("@/src/server/leave/leave");
const { GET: getHoursProof } = await import("@/app/time/hours-proof/[declarationId]/route");

type Viewer = { memberId: string; isAdmin: boolean };

/** Every way to a file that a member has, answering with its storage key, or null when refused. */
const openers = {
  payslip: (id: string, { memberId, isAdmin }: Viewer) =>
    createPayslipReadUrl(
      { payslipId: id, actorMemberId: memberId, isAdmin, disposition: "inline" },
      { storage },
    ).catch(refused("Payslip not found.")),
  sickNote: (id: string, viewer: Viewer) =>
    createLeaveAttachmentReadUrl(
      { leaveId: id, viewer, disposition: "attachment" },
      { storage },
    ).catch(refused("Leave not found.")),
  hoursProof: async (id: string, { memberId }: Viewer) => {
    session.memberId = memberId;
    const request = new Request(`http://localhost/time/hours-proof/${id}`);
    const response = await getHoursProof(request, {
      params: Promise.resolve({ declarationId: id }),
    });
    if (response.status === 200) return response.text();
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    return null;
  },
};

/** Refused the same way as an id that does not exist; any other failure is a failure. */
function refused(message: string) {
  return (error: Error) => {
    expect(error.message).toBe(message);
    return null;
  };
}

async function everyFile(tx: Tx) {
  const [payslips, leaves, declarations] = [
    await tx.payslip.findMany({ select: { id: true, employeeMemberId: true } }),
    await tx.leave.findMany({
      where: { attachmentDocumentId: { not: null }, deletedAt: null },
      select: { id: true, memberId: true },
    }),
    await tx.monthlyHourDeclaration.findMany({
      where: { proofDocumentId: { not: null } },
      select: { id: true, memberId: true },
    }),
  ];
  return [
    ...payslips.map(({ id, employeeMemberId: owner }) => ({ kind: "payslip" as const, id, owner })),
    ...leaves.map(({ id, memberId: owner }) => ({ kind: "sickNote" as const, id, owner })),
    ...declarations.map(({ id, memberId: owner }) => ({ kind: "hoursProof" as const, id, owner })),
  ];
}

describe.runIf(process.env.RUN_DB_TESTS === "1")("opening a file by its id", () => {
  afterAll(() => prisma.$disconnect());

  it("gives a member their own files and refuses everybody else's", async () => {
    await rolledBack(async (tx) => {
      const members = await addFilesForEveryone(tx);
      const files = await everyFile(tx);
      session.tx = tx;
      try {
        for (const kind of ["payslip", "sickNote", "hoursProof"] as const) {
          const owners = files.filter((file) => file.kind === kind).map(({ owner }) => owner);
          expect(new Set(owners).size, kind).toBeGreaterThan(1);
        }

        for (const { id: memberId, email } of members) {
          for (const { kind, id, owner } of files) {
            const opened = await openers[kind](id, { memberId, isAdmin: false });
            const label = `${email} opens the ${kind} of ${owner}`;
            if (owner === memberId) expect(opened, label).toBeTruthy();
            else expect(opened, label).toBeNull();
          }
        }

        // The same ids do open for an admin, so it is the owner that decided above.
        const admin = { memberId: members.find(({ role }) => role === "ADMIN")!.id, isAdmin: true };
        for (const { kind, id } of files) {
          if (kind !== "hoursProof") expect(await openers[kind](id, admin)).toBeTruthy();
        }
      } finally {
        session.tx = null;
      }
    });
  }, 60_000);
});
