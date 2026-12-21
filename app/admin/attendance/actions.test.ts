import { beforeEach, describe, expect, it, vi } from "vitest";

const sendAttendanceToAccountant = vi.fn();
const acknowledgeAttendanceMonth = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/src/server/auth/app-access", () => ({
  requireAdminAppMemberForAction: vi.fn(async () => ({
    member: { id: "admin-1" },
    authUser: { email: "admin@rolloutit.net" },
  })),
}));
vi.mock("@/src/server/attendance/attendance-send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/attendance/attendance-send")>()),
  sendAttendanceToAccountant: (...args: unknown[]) => sendAttendanceToAccountant(...args),
}));
vi.mock("@/src/server/attendance/attendance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/attendance/attendance")>()),
  acknowledgeAttendanceMonth: (...args: unknown[]) => acknowledgeAttendanceMonth(...args),
}));
vi.mock("@/src/server/db/client", () => ({ prisma: {} }));

const { acknowledgeAttendanceMonthAction, sendAttendanceToAccountantAction } =
  await import("./actions");
const { AttendanceSendError } = await import("@/src/server/attendance/attendance-send");
const { AttendanceError } = await import("@/src/server/attendance/attendance");

const input = {
  year: 2027,
  months: [1],
  hash: "a".repeat(64),
  idempotencyKey: "7f1c2a3e-5b6d-4e8f-9a0b-1c2d3e4f5a6b",
  subject: "Munkaidőnapló 2027 január",
  body: "Sziasztok!",
};

describe("sendAttendanceToAccountantAction", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [{ status: "SENT", duplicate: false }, "sent"],
    [{ status: "SENT", duplicate: true }, "duplicate"],
    // An earlier attempt that failed is not "already sent": the dialog offers a fresh try.
    [{ status: "FAILED", duplicate: true }, "failed"],
    [{ status: "FAILED", duplicate: false }, "failed"],
    // Nor is one that never finished: whether its mail went out is unknown.
    [{ status: "PENDING", duplicate: true }, "pending"],
  ] as const)("reports %o as %s", async (result, expected) => {
    sendAttendanceToAccountant.mockResolvedValue({ exportId: "export-1", ...result });

    await expect(sendAttendanceToAccountantAction(input)).resolves.toEqual({
      status: expected,
      exportId: "export-1",
    });
  });

  it("passes the signed-in admin as the Reply-To and never a recipient from the request", async () => {
    sendAttendanceToAccountant.mockResolvedValue({
      exportId: "export-1",
      status: "SENT",
      duplicate: false,
    });

    await sendAttendanceToAccountantAction({ ...input, to: ["attacker@evil.test"] });

    const call = sendAttendanceToAccountant.mock.calls[0]![0] as Record<string, unknown>;
    expect(call.actor).toEqual({ memberId: "admin-1", email: "admin@rolloutit.net" });
    expect(JSON.stringify(call)).not.toContain("attacker@evil.test");
  });

  it.each([
    ["a key that is not a UUID", { idempotencyKey: "key-1" }],
    ["a malformed hash", { hash: "not-a-hash" }],
    ["a month out of range", { months: [13] }],
    ["no months", { months: [] }],
    ["an empty subject", { subject: "" }],
  ])("refuses %s without reaching the domain", async (_label, override) => {
    await expect(sendAttendanceToAccountantAction({ ...input, ...override })).resolves.toEqual({
      status: "error",
    });
    expect(sendAttendanceToAccountant).not.toHaveBeenCalled();
  });

  it("maps the domain's refusals", async () => {
    sendAttendanceToAccountant.mockRejectedValueOnce(new AttendanceSendError("STALE"));
    await expect(sendAttendanceToAccountantAction(input)).resolves.toEqual({ status: "stale" });

    sendAttendanceToAccountant.mockRejectedValueOnce(
      new AttendanceSendError("BLOCKED", ["placeholderRecipient"]),
    );
    await expect(sendAttendanceToAccountantAction(input)).resolves.toEqual({
      status: "blocked",
      blockers: ["placeholderRecipient"],
    });
  });
});

describe("acknowledgeAttendanceMonthAction", () => {
  beforeEach(() => vi.clearAllMocks());

  const acknowledge = { year: 2027, month: 1, hash: "a".repeat(64) };

  it("tells the admin when the holiday calendar is missing", async () => {
    acknowledgeAttendanceMonth.mockRejectedValueOnce(
      new AttendanceError("The holiday calendar is not available.", "HOLIDAYS_UNAVAILABLE"),
    );
    await expect(acknowledgeAttendanceMonthAction(acknowledge)).resolves.toEqual({
      status: "holidaysUnavailable",
    });
  });

  it("reports a changed record as stale", async () => {
    acknowledgeAttendanceMonth.mockRejectedValueOnce(new AttendanceError("changed", "STALE"));
    await expect(acknowledgeAttendanceMonthAction(acknowledge)).resolves.toEqual({
      status: "stale",
    });
  });

  it("refuses a malformed hash without reaching the domain", async () => {
    await expect(
      acknowledgeAttendanceMonthAction({ ...acknowledge, hash: "nope" }),
    ).resolves.toEqual({ status: "error" });
    expect(acknowledgeAttendanceMonth).not.toHaveBeenCalled();
  });
});
