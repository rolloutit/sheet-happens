import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ObjectStorage } from "@/src/server/storage/object-storage";

const archived = {
  id: "m1",
  authUserId: "u1",
  email: "ann@example.com",
  firstName: "Ann",
  lastName: "Kiss",
  displayName: "Ann Kiss",
  avatarStorageBucket: "bucket",
  avatarStorageKey: "avatars/m1/a.png",
  deletedAt: new Date("2026-12-01T00:00:00.000Z") as Date | null,
  anonymizedAt: null as Date | null,
};
const db = vi.hoisted(() => ({
  member: { findUnique: vi.fn() },
  document: { findMany: vi.fn(), count: vi.fn(async () => 2) },
  contractDocument: { count: vi.fn(async () => 3) },
  sickNoteExport: { findMany: vi.fn() },
  $transaction: vi.fn(async () => ({ memberId: "m1", displayName: "Volt munkatárs #1" })),
}));

vi.mock("@/src/server/db/client", () => ({ prisma: db }));

const { anonymizeMember, getAnonymizationPreview } = await import("./anonymize");

const deleteObject = vi.fn(async () => undefined);
const storage = { deleteObject } as unknown as ObjectStorage;
const run = (acceptUnsentSickNotes = false) =>
  anonymizeMember({ memberId: "m1", actorMemberId: "admin", acceptUnsentSickNotes }, { storage });

beforeEach(() => {
  vi.clearAllMocks();
  db.member.findUnique.mockResolvedValue(archived);
  db.document.findMany.mockResolvedValue([
    { id: "sent", storageBucket: "bucket", storageKey: "notes/sent", deletedAt: null },
    { id: "unsent", storageBucket: "bucket", storageKey: "notes/unsent", deletedAt: null },
  ]);
  db.sickNoteExport.findMany.mockResolvedValue([{ documentIds: ["sent", "other"] }]);
});

describe("anonymizeMember", () => {
  it.each([
    ["a member who is not archived", { deletedAt: null }],
    ["a member who is already anonymized", { anonymizedAt: new Date() }],
  ])("refuses %s without touching a file", async (_, change) => {
    db.member.findUnique.mockResolvedValue({ ...archived, ...change });

    await expect(run(true)).rejects.toThrow(/anonymized/);
    expect(deleteObject).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("stops at a sick note the accountant never got until the admin accepts it", async () => {
    await expect(run()).rejects.toThrow(/not been sent/);
    expect(deleteObject).not.toHaveBeenCalled();

    await run(true);
    expect(deleteObject).toHaveBeenCalledTimes(3);
    expect(db.$transaction).toHaveBeenCalledOnce();
  });

  it("changes nothing in the database when a file cannot be deleted", async () => {
    deleteObject.mockRejectedValueOnce(new Error("storage down"));

    await expect(run(true)).rejects.toThrow("storage down");
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("getAnonymizationPreview", () => {
  it("counts what goes and what stays", async () => {
    expect(await getAnonymizationPreview("m1")).toEqual({
      sickNotes: 2,
      unsentSickNotes: 1,
      payslips: 2,
      invoices: 2,
      contracts: 3,
    });
  });
});
