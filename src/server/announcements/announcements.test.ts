import { beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.fn<(args: unknown) => Promise<{ id: string } | null>>();
const create = vi.fn<(args: unknown) => Promise<unknown>>();

vi.mock("@/src/server/db/client", () => ({
  prisma: {
    auditLog: {
      findFirst: (args: unknown) => findFirst(args),
      create: (args: unknown) => create(args),
    },
  },
}));

const { isAnnouncementRecipient, markAnnouncementSeen, shouldShowAnnouncement } =
  await import("./announcements");

const kitti = { id: "member-kitti", email: "Kitti@RolloutIT.net ", role: "ADMIN" as const };

describe("announcements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findFirst.mockResolvedValue(null);
    create.mockResolvedValue({});
  });

  it("addresses the sick-note gift to Kitti as an admin, whatever the address's case", () => {
    expect(isAnnouncementRecipient("sick-notes-2026", kitti)).toBe(true);
    expect(isAnnouncementRecipient("sick-notes-2026", { ...kitti, role: "MEMBER" })).toBe(false);
    expect(
      isAnnouncementRecipient("sick-notes-2026", { ...kitti, email: "admin@example.com" }),
    ).toBe(false);
  });

  it("shows it until a seen row exists for that member", async () => {
    expect(await shouldShowAnnouncement("sick-notes-2026", kitti)).toBe(true);
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        action: "announcement.seen",
        targetType: "announcement",
        targetId: "sick-notes-2026",
        actorMemberId: "member-kitti",
      },
      select: { id: true },
    });

    findFirst.mockResolvedValue({ id: "audit-1" });
    expect(await shouldShowAnnouncement("sick-notes-2026", kitti)).toBe(false);
  });

  it("never queries for someone it is not addressed to", async () => {
    expect(
      await shouldShowAnnouncement("sick-notes-2026", { ...kitti, email: "admin@example.com" }),
    ).toBe(false);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("writes the seen row once", async () => {
    expect(
      await markAnnouncementSeen({
        key: "sick-notes-2026",
        member: kitti,
        requestMetadata: { ipAddress: "203.0.113.7", userAgent: "test-agent" },
      }),
    ).toBe(true);
    expect(create).toHaveBeenCalledWith({
      data: {
        actorMemberId: "member-kitti",
        action: "announcement.seen",
        targetType: "announcement",
        targetId: "sick-notes-2026",
        channel: "WEB",
        ipAddress: "203.0.113.7",
        userAgent: "test-agent",
      },
    });

    findFirst.mockResolvedValue({ id: "audit-1" });
    create.mockClear();
    expect(await markAnnouncementSeen({ key: "sick-notes-2026", member: kitti })).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("leaves no trace for a replay by someone else", async () => {
    expect(
      await markAnnouncementSeen({
        key: "sick-notes-2026",
        member: { id: "admin-2", email: "admin@example.com", role: "ADMIN" },
      }),
    ).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });
});
