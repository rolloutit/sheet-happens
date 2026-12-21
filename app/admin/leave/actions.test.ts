import { beforeEach, describe, expect, it, vi } from "vitest";

const reconcileLeaveFromLatestPayslips = vi.fn();
const requireAdminAppMemberForAction = vi.fn();
const revalidatePath = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "x-forwarded-for": "203.0.113.7" })),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));
vi.mock("@/src/server/auth/app-access", () => ({
  requireAdminAppMemberForAction: (...args: unknown[]) => requireAdminAppMemberForAction(...args),
}));
vi.mock("@/src/server/payslips", () => ({
  reconcileLeaveFromLatestPayslips: (...args: unknown[]) =>
    reconcileLeaveFromLatestPayslips(...args),
}));
vi.mock("@/src/server/db/client", () => ({ prisma: {} }));

const { reconcileLeaveFromPayslipsAction } = await import("./actions");
const { AuthorizationError, AuthenticationError } = await import("@/src/server/auth/session");

const results = [
  {
    memberId: "member-1",
    memberName: "Teszt Elek",
    outcome: {
      status: "matched",
      year: 2026,
      asOfMonth: "2026-11",
      numbers: { allowanceHalfDays: 66, usedHalfDays: 22, availableHalfDays: 44 },
    },
  },
  {
    memberId: "member-2",
    memberName: "Minta Mária",
    outcome: { status: "skipped", reason: "no_payslip" },
  },
];

describe("reconcileLeaveFromPayslipsAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireAdminAppMemberForAction.mockResolvedValue({ member: { id: "admin-1" } });
  });

  it("reconciles as the signed-in admin and returns one result per member", async () => {
    reconcileLeaveFromLatestPayslips.mockResolvedValue(results);

    await expect(reconcileLeaveFromPayslipsAction()).resolves.toEqual({
      status: "success",
      message: "payslipReconcile.done",
      results,
    });

    expect(reconcileLeaveFromLatestPayslips).toHaveBeenCalledWith({
      actorMemberId: "admin-1",
      requestMetadata: { ipAddress: "203.0.113.7", userAgent: null },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/leave");
    expect(revalidatePath).toHaveBeenCalledWith("/leave");
  });

  it.each([
    ["not signed in", new AuthenticationError()],
    ["not an admin", new AuthorizationError()],
  ])("refuses someone who is %s without touching any balance", async (_label, error) => {
    requireAdminAppMemberForAction.mockRejectedValue(error);

    await expect(reconcileLeaveFromPayslipsAction()).resolves.toEqual({
      status: "error",
      message: "errors.notAllowed",
      results: [],
    });
    expect(reconcileLeaveFromLatestPayslips).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure as an error with no results", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    reconcileLeaveFromLatestPayslips.mockRejectedValue(new Error("database down"));

    await expect(reconcileLeaveFromPayslipsAction()).resolves.toEqual({
      status: "error",
      message: "payslipReconcile.failed",
      results: [],
    });
  });
});
