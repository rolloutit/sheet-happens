import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/src/server/db/client", () => ({
  prisma: { transferredWorkday: { findMany: async () => [] } },
}));

const { endScheduleForProfileChange, startScheduleForProfileChange, ScheduleError } =
  await import("./schedules");

const now = new Date("2027-01-15T10:00:00.000Z");
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

type Period = { id: string; validFrom: string; validTo: string | null };

/** A transaction that records the order of what it was asked to do. */
function fakeTx(input: { periods: Period[]; leaves?: Array<[string, string]> }) {
  const calls: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async () => {
      calls.push("lock");
      return [];
    }),
    employmentSchedule: {
      findMany: vi.fn(async () => {
        calls.push("periods");
        return input.periods.map((period) => ({
          id: period.id,
          memberId: "member-1",
          preset: "FULL_40",
          validFrom: date(period.validFrom),
          validTo: period.validTo ? date(period.validTo) : null,
          needsReview: false,
        }));
      }),
      update: vi.fn(async () => calls.push("update")),
      delete: vi.fn(async () => calls.push("delete")),
      create: vi.fn(async () => {
        calls.push("create");
        return { id: "period-new" };
      }),
    },
    leave: {
      findMany: vi.fn(async () =>
        (input.leaves ?? []).map(([start, end], index) => ({
          id: `leave-${index + 1}`,
          startDate: date(start),
          endDate: date(end),
        })),
      ),
    },
    auditLog: { create: vi.fn(async () => calls.push("audit")) },
  };
  return { tx, calls };
}

const transition = { memberId: "member-1", actorMemberId: "admin-1", now };

describe("endScheduleForProfileChange", () => {
  beforeEach(() => vi.clearAllMocks());

  it("takes the member lock before it reads or writes the periods", async () => {
    const { tx, calls } = fakeTx({
      periods: [{ id: "p1", validFrom: "2025-01-01", validTo: null }],
    });

    await endScheduleForProfileChange(tx as never, { ...transition, from: "2027-03-01" });

    expect(calls[0]).toBe("lock");
    expect(tx.employmentSchedule.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({ validTo: date("2027-02-28") }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it("refuses to end the employment under recorded leave, and writes nothing", async () => {
    const { tx } = fakeTx({
      periods: [{ id: "p1", validFrom: "2025-01-01", validTo: null }],
      leaves: [
        ["2027-02-22", "2027-02-26"],
        ["2027-06-01", "2027-06-10"],
      ],
    });

    const result = endScheduleForProfileChange(tx as never, { ...transition, from: "2027-03-01" });

    await expect(result).rejects.toBeInstanceOf(ScheduleError);
    await expect(result).rejects.toMatchObject({
      code: "LEAVE_OUTSIDE",
      leaves: [{ id: "leave-2", startDate: "2027-06-01", endDate: "2027-06-10" }],
    });
    expect(tx.employmentSchedule.update).not.toHaveBeenCalled();
    expect(tx.employmentSchedule.delete).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("refuses a leave that only starts before the cut and runs past it", async () => {
    const { tx } = fakeTx({
      periods: [{ id: "p1", validFrom: "2025-01-01", validTo: null }],
      leaves: [["2027-02-25", "2027-03-03"]],
    });

    await expect(
      endScheduleForProfileChange(tx as never, { ...transition, from: "2027-03-01" }),
    ).rejects.toMatchObject({ code: "LEAVE_OUTSIDE" });
  });

  it("deletes a period that only starts after the cut, when no leave depends on it", async () => {
    const { tx } = fakeTx({
      periods: [
        { id: "p1", validFrom: "2025-01-01", validTo: "2027-04-30" },
        { id: "p2", validFrom: "2027-05-01", validTo: null },
      ],
      leaves: [["2027-01-04", "2027-01-08"]],
    });

    await endScheduleForProfileChange(tx as never, { ...transition, from: "2027-03-01" });

    expect(tx.employmentSchedule.delete).toHaveBeenCalledWith({ where: { id: "p2" } });
    expect(tx.employmentSchedule.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "p1" } }),
    );
  });

  it("refuses when a later period it would delete carries leave", async () => {
    const { tx } = fakeTx({
      periods: [
        { id: "p1", validFrom: "2025-01-01", validTo: "2027-04-30" },
        { id: "p2", validFrom: "2027-05-01", validTo: null },
      ],
      leaves: [["2027-05-10", "2027-05-12"]],
    });

    await expect(
      endScheduleForProfileChange(tx as never, { ...transition, from: "2027-03-01" }),
    ).rejects.toMatchObject({ code: "LEAVE_OUTSIDE" });
    expect(tx.employmentSchedule.delete).not.toHaveBeenCalled();
  });

  it("leaves a period that already ended before the cut alone", async () => {
    const { tx } = fakeTx({
      periods: [{ id: "p1", validFrom: "2025-01-01", validTo: "2026-12-31" }],
    });

    await endScheduleForProfileChange(tx as never, { ...transition, from: "2027-03-01" });

    expect(tx.employmentSchedule.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("startScheduleForProfileChange", () => {
  beforeEach(() => vi.clearAllMocks());

  it("takes the member lock, then opens a period for review", async () => {
    const { tx, calls } = fakeTx({ periods: [] });

    await startScheduleForProfileChange(tx as never, { ...transition, from: "2027-03-01" });

    expect(calls.slice(0, 3)).toEqual(["lock", "periods", "create"]);
    expect(tx.employmentSchedule.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ validFrom: date("2027-03-01"), needsReview: true }),
      }),
    );
  });

  it("opens nothing when a period already covers the date", async () => {
    const { tx } = fakeTx({ periods: [{ id: "p1", validFrom: "2025-01-01", validTo: null }] });

    await startScheduleForProfileChange(tx as never, { ...transition, from: "2027-03-01" });

    expect(tx.employmentSchedule.create).not.toHaveBeenCalled();
  });
});
