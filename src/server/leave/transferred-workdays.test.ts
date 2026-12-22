import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  publicHoliday: { findFirst: vi.fn(async (): Promise<unknown> => null) },
  transferredWorkday: {
    createMany: vi.fn(async () => ({ count: 1 })),
    findUnique: vi.fn(async (): Promise<unknown> => null),
    delete: vi.fn(async () => ({})),
  },
  auditLog: { create: vi.fn(async () => ({})) },
}));

vi.mock("@/src/server/db/client", () => ({
  prisma: { ...db, $transaction: (run: (tx: typeof db) => unknown) => run(db) },
}));

const { addTransferredWorkday, removeTransferredWorkday } = await import("./transferred-workdays");

const pair = { workedDate: "2026-08-08", restDate: "2026-08-21", actorMemberId: "admin-1" };

beforeEach(() => vi.clearAllMocks());

describe("addTransferredWorkday", () => {
  it("stores the pair and audits it", async () => {
    await addTransferredWorkday(pair);

    expect(db.transferredWorkday.createMany).toHaveBeenCalledOnce();
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "transferred_workday.added",
        after: { workedDate: "2026-08-08", restDate: "2026-08-21" },
      }),
    });
  });

  it.each([
    [{ workedDate: "2026-08-07" }, "NOT_A_WEEKEND"],
    [{ restDate: "2026-08-22" }, "NOT_A_WEEKDAY"],
    [{ restDate: "2026-02-30" }, "INVALID_DATE"],
  ])("refuses %o", async (change, code) => {
    await expect(addTransferredWorkday({ ...pair, ...change })).rejects.toMatchObject({ code });
    expect(db.transferredWorkday.createMany).not.toHaveBeenCalled();
  });

  it("refuses a public holiday and a date already listed", async () => {
    db.publicHoliday.findFirst.mockResolvedValueOnce({ date: new Date() });
    await expect(addTransferredWorkday(pair)).rejects.toMatchObject({ code: "HOLIDAY" });

    db.transferredWorkday.createMany.mockResolvedValueOnce({ count: 0 });
    await expect(addTransferredWorkday(pair)).rejects.toMatchObject({ code: "DUPLICATE" });
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("removeTransferredWorkday", () => {
  it("refuses a pair that is not listed", async () => {
    await expect(
      removeTransferredWorkday({ workedDate: "2026-08-08", actorMemberId: "admin-1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
