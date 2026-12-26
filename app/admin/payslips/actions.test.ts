import { beforeEach, describe, expect, it, vi } from "vitest";

const uploadPayslip = vi.fn();
const reviewPayslipBatch = vi.fn();
const cutPayslipBatchPages = vi.fn();
const importPayslipBatch = vi.fn();
const requireAdminAppMemberForAction = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));
vi.mock("@/src/server/auth/app-access", () => ({
  requireAdminAppMemberForAction: (...args: unknown[]) => requireAdminAppMemberForAction(...args),
}));
vi.mock("@/src/server/payslips", () => ({
  PAYSLIP_MAX_BYTES: 10 * 1024 * 1024,
  PayslipError: class PayslipError extends Error {},
  uploadPayslip: (...args: unknown[]) => uploadPayslip(...args),
  deletePayslip: vi.fn(),
  PayslipBatchError: class PayslipBatchError extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  },
  reviewPayslipBatch: (...args: unknown[]) => reviewPayslipBatch(...args),
  cutPayslipBatchPages: (...args: unknown[]) => cutPayslipBatchPages(...args),
  importPayslipBatch: (...args: unknown[]) => importPayslipBatch(...args),
}));
vi.mock("@/src/server/db/client", () => ({ prisma: {} }));

const {
  importPayslipBatchAction,
  readPayslipBatchPagesAction,
  reviewPayslipBatchAction,
  uploadPayslipAction,
} = await import("./actions");
const { PayslipBatchError } = await import("@/src/server/payslips");
const { AuthorizationError } = await import("@/src/server/auth/session");

function form(overrides: Record<string, string | File> = {}) {
  const data = new FormData();
  data.set("employeeMemberId", "7f1c2a3e-5b6d-4e8f-9a0b-1c2d3e4f5a6b");
  data.set("periodStart", "2026-11-01");
  data.set(
    "payslipFile",
    new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "payslip.pdf", {
      type: "application/pdf",
    }),
  );
  for (const [key, value] of Object.entries(overrides)) data.set(key, value);
  return data;
}

const idle = { status: "idle" as const, message: "" };

describe("uploadPayslipAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireAdminAppMemberForAction.mockResolvedValue({ member: { id: "admin-1" } });
  });

  it("hands the leave reconciliation outcome back to the admin", async () => {
    const outcome = {
      status: "updated",
      year: 2026,
      asOfMonth: "2026-11",
      before: { allowanceHalfDays: null, usedHalfDays: 0, availableHalfDays: null },
      after: { allowanceHalfDays: 66, usedHalfDays: 22, availableHalfDays: 44 },
      allowance: "set",
    };
    uploadPayslip.mockResolvedValue({
      payslipId: "p-1",
      documentId: "d-1",
      replaced: false,
      leaveReconciliation: outcome,
    });

    await expect(uploadPayslipAction(idle, form())).resolves.toEqual({
      status: "success",
      message: "admin.upload.success",
      replaced: false,
      leaveReconciliation: outcome,
    });
    expect(uploadPayslip).toHaveBeenCalledWith(
      expect.objectContaining({ actorMemberId: "admin-1", periodStart: expect.any(Date) }),
    );
  });

  it("still succeeds when the PDF could not be reconciled, and says why", async () => {
    const outcome = { status: "skipped", reason: "name_mismatch", year: 2026 };
    uploadPayslip.mockResolvedValue({
      payslipId: "p-1",
      documentId: "d-1",
      replaced: true,
      leaveReconciliation: outcome,
    });

    await expect(uploadPayslipAction(idle, form())).resolves.toMatchObject({
      status: "success",
      message: "admin.upload.replaced",
      leaveReconciliation: outcome,
    });
  });

  it("refuses someone who is not an admin", async () => {
    requireAdminAppMemberForAction.mockRejectedValue(new AuthorizationError());
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(uploadPayslipAction(idle, form())).resolves.toEqual({
      status: "error",
      message: "errors.notAllowed",
    });
    expect(uploadPayslip).not.toHaveBeenCalled();
  });

  it.each([
    ["a malformed month", { periodStart: "2026-11-15" }],
    ["no employee", { employeeMemberId: "not-a-uuid" }],
  ])("refuses %s before reaching the domain", async (_label, override) => {
    const result = await uploadPayslipAction(idle, form(override));
    expect(result.status).toBe("error");
    expect(uploadPayslip).not.toHaveBeenCalled();
  });
});

describe("the payslip batch actions", () => {
  const decision = {
    pages: [1],
    month: "2026-11",
    memberId: "7f1c2a3e-5b6d-4e8f-9a0b-1c2d3e4f5a6b",
    replace: false,
  };
  const newEmployee = {
    firstName: "Elek",
    lastName: "Teszt",
    email: "elek@example.com",
    startDate: "2026-11-01",
    preset: "FULL_40",
  };
  const decisions = (...list: unknown[]) => form({ decisions: JSON.stringify(list) });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    requireAdminAppMemberForAction.mockResolvedValue({ member: { id: "admin-1" } });
  });

  it("lets nobody but an admin near the file", async () => {
    requireAdminAppMemberForAction.mockRejectedValue(new AuthorizationError());
    const refused = { status: "error", message: "errors.notAllowed" };
    await expect(reviewPayslipBatchAction(form())).resolves.toEqual(refused);
    await expect(readPayslipBatchPagesAction(form({ pages: "[1]" }))).resolves.toEqual(refused);
    await expect(importPayslipBatchAction(decisions(decision))).resolves.toEqual(refused);
    for (const domain of [reviewPayslipBatch, cutPayslipBatchPages, importPayslipBatch]) {
      expect(domain).not.toHaveBeenCalled();
    }
  });

  it("says when the PDF itself is the problem", async () => {
    reviewPayslipBatch.mockRejectedValue(new PayslipBatchError("unreadable"));
    await expect(reviewPayslipBatchAction(form())).resolves.toEqual({
      status: "error",
      message: "batch.errors.unreadable",
    });
  });

  it("passes on what was confirmed, for somebody known and somebody new", async () => {
    importPayslipBatch.mockResolvedValue([]);
    const { memberId, ...rest } = decision;
    const list = [
      { ...rest, memberId },
      { ...rest, pages: [2, 3], newEmployee },
    ];
    await expect(importPayslipBatchAction(decisions(...list))).resolves.toEqual({
      status: "success",
      results: [],
    });
    expect(importPayslipBatch).toHaveBeenCalledWith(
      expect.objectContaining({ actorMemberId: "admin-1", decisions: list }),
    );
  });

  it.each([
    ["nothing", []],
    ["a malformed month", [{ ...decision, month: "2026-13" }]],
    ["nobody to give it to", [{ ...decision, memberId: undefined }]],
    ["no pages", [{ ...decision, pages: [] }]],
    [
      "a new employee without an email address",
      [{ ...decision, memberId: undefined, newEmployee: { ...newEmployee, email: "elek" } }],
    ],
  ])("refuses %s before reaching the domain", async (_label, list) => {
    const result = await importPayslipBatchAction(decisions(...list));
    expect(result).toEqual({ status: "error", message: "errors.batchFailed" });
    expect(importPayslipBatch).not.toHaveBeenCalled();
  });
});
