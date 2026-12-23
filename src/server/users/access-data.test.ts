import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ObjectStorage } from "@/src/server/storage/object-storage";

const db = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    member: { findUniqueOrThrow: vi.fn(), update: vi.fn() },
    apiToken: { deleteMany: vi.fn(async () => ({ count: 2 })) },
    passwordSignInLockout: { deleteMany: vi.fn() },
    verification: { deleteMany: vi.fn() },
    user: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    auditLog: { create: vi.fn() },
  };
  return {
    tx,
    $queryRaw: vi.fn(),
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    jobRun: { createMany: vi.fn(), update: vi.fn() },
  };
});

vi.mock("@/src/server/db/client", () => ({ prisma: db }));

const { purgeArchivedAccessData } = await import("./access-data");

const now = new Date("2027-04-10T06:00:00.000Z");
const deleteObject = vi.fn(async (): Promise<void> => undefined);
const storage = { deleteObject } as unknown as ObjectStorage;
const run = () => purgeArchivedAccessData({ now, storage });
const member = (id: string) => ({
  id,
  authUserId: `user-${id}`,
  email: `${id}@example.com`,
  authUser: { email: `${id}@old.example.com` },
  avatarStorageBucket: "bucket",
  avatarStorageKey: `avatars/${id}.png`,
});

/** `stillDue` is what the check inside the transaction finds. */
function setDue(ids: string[], stillDue: string[] = ids) {
  db.$queryRaw.mockResolvedValue(ids.map((id) => ({ id })));
  db.tx.$queryRaw.mockImplementation(async (query: TemplateStringsArray, ...values: unknown[]) =>
    query.join("").includes("FOR UPDATE")
      ? []
      : stillDue.filter((id) => values.includes(id)).map((id) => ({ id })),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  db.jobRun.createMany.mockResolvedValue({ count: 1 });
  db.tx.member.findUniqueOrThrow.mockImplementation(async ({ where }) => member(where.id));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("purgeArchivedAccessData", () => {
  it("does nothing when the day is already claimed", async () => {
    db.jobRun.createMany.mockResolvedValue({ count: 0 });

    expect(await run()).toBeNull();
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it("looks for members archived at least 90 days ago", async () => {
    setDue([]);

    expect(await run()).toEqual({ purged: 0, failed: 0 });
    expect(db.$queryRaw.mock.calls[0]).toContainEqual(new Date("2027-01-10T06:00:00.000Z"));
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("unlinks and deletes the auth user, then the picture, and logs it without personal data", async () => {
    setDue(["a"]);

    expect(await run()).toEqual({ purged: 1, failed: 0 });
    const order = [db.tx.member.update, db.tx.user.deleteMany, db.tx.auditLog.create, deleteObject];
    const calls = order.map((mock) => mock.mock.invocationCallOrder[0] ?? 0);
    expect(calls).toEqual([...calls].sort((a, b) => a - b));
    expect(deleteObject).toHaveBeenCalledWith({ bucket: "bucket", key: "avatars/a.png" });
    expect(db.tx.auditLog.create).toHaveBeenCalledWith({
      data: {
        action: "member.access_data_purged",
        targetType: "member",
        targetId: "a",
        after: {
          retentionDays: 90,
          deletedAuthUser: true,
          deletedApiTokens: 2,
          deletedAvatar: true,
        },
      },
    });
  });

  it("leaves a member who was restored after the list was read", async () => {
    setDue(["a"], []);

    expect(await run()).toEqual({ purged: 0, failed: 0 });
    expect(db.tx.member.update).not.toHaveBeenCalled();
    expect(deleteObject).not.toHaveBeenCalled();
  });

  it("goes on after a member who fails, and marks the run as failed", async () => {
    setDue(["a", "b"]);
    deleteObject.mockRejectedValueOnce(new Error("storage down"));

    expect(await run()).toEqual({ purged: 1, failed: 1 });
    await expect(db.$transaction.mock.results[0]?.value).rejects.toThrow("storage down");
    expect(db.jobRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED", metadata: { purged: 1, failed: 1 } }),
      }),
    );
  });

  it("gives up on storage that never answers", async () => {
    vi.useFakeTimers();
    setDue(["a"]);
    deleteObject.mockReturnValueOnce(new Promise(() => undefined));

    const result = run();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toEqual({ purged: 0, failed: 1 });
  });
});
