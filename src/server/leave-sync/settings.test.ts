import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => {
  const client = {
    notificationConfiguration: { findUnique: vi.fn(), upsert: vi.fn(async () => ({})) },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  client.$transaction.mockImplementation(async (run: (tx: typeof client) => Promise<unknown>) =>
    run(client),
  );
  return client;
});
const slack = vi.hoisted(() => {
  class SlackError extends Error {
    constructor(
      message: string,
      readonly code: string,
    ) {
      super(message);
    }
  }
  return { SlackError, listSlackBotChannels: vi.fn() };
});

vi.mock("@/src/server/db/client", () => ({ prisma: db }));
vi.mock("./slack", () => slack);

const {
  getLeaveSlackChannelOptions,
  getLeaveSlackChannelSetting,
  LeaveSlackChannelError,
  resolveLeaveSyncConfig,
  updateLeaveSlackChannel,
} = await import("./settings");

const env = { LEAVE_SYNC_SLACK_BOT_TOKEN: "xoxb-test" };
const devTest = { id: "G0DEVTEST", name: "ooo-dev-test", isPrivate: true };
const ooo = { id: "C022YEKC065", name: "ooo", isPrivate: false };

beforeEach(() => {
  db.notificationConfiguration.findUnique.mockReset().mockResolvedValue(null);
  db.notificationConfiguration.upsert.mockClear();
  db.auditLog.create.mockClear();
  slack.listSlackBotChannels.mockReset().mockResolvedValue([devTest, ooo]);
});

describe("the stored Slack channel", () => {
  it("is null until an admin chooses one", async () => {
    await expect(getLeaveSlackChannelSetting()).resolves.toBeNull();
    db.notificationConfiguration.findUnique.mockResolvedValueOnce({
      leaveSlackChannelId: null,
      leaveSlackChannelName: "ooo",
    });
    await expect(getLeaveSlackChannelSetting()).resolves.toBeNull();
  });

  it("turns Slack on only together with the bot token", async () => {
    db.notificationConfiguration.findUnique.mockResolvedValue({
      leaveSlackChannelId: devTest.id,
      leaveSlackChannelName: devTest.name,
    });

    await expect(resolveLeaveSyncConfig(env)).resolves.toMatchObject({
      slack: { state: "enabled", botToken: "xoxb-test", channelId: devTest.id },
    });
    await expect(resolveLeaveSyncConfig({})).resolves.toMatchObject({
      slack: { state: "disabled" },
    });
  });

  it("leaves Slack waiting for a channel when none is stored", async () => {
    await expect(resolveLeaveSyncConfig(env)).resolves.toMatchObject({
      slack: { state: "noChannel" },
    });
  });
});

describe("the channels an admin can choose from", () => {
  it("are the bot's channels", async () => {
    await expect(getLeaveSlackChannelOptions(env)).resolves.toEqual({
      state: "ok",
      channels: [devTest, ooo],
    });
    expect(slack.listSlackBotChannels).toHaveBeenCalledWith({ botToken: "xoxb-test" }, {});
  });

  it("are not asked from Slack without a usable bot token", async () => {
    await expect(getLeaveSlackChannelOptions({})).resolves.toEqual({ state: "disabled" });
    await expect(
      getLeaveSlackChannelOptions({ LEAVE_SYNC_SLACK_BOT_TOKEN: "xoxp-user" }),
    ).resolves.toEqual({ state: "invalid" });
    expect(slack.listSlackBotChannels).not.toHaveBeenCalled();
  });

  it("report Slack's error code instead of throwing", async () => {
    slack.listSlackBotChannels.mockRejectedValueOnce(
      new slack.SlackError("users.conversations failed", "missing_scope"),
    );
    await expect(getLeaveSlackChannelOptions(env)).resolves.toEqual({
      state: "error",
      code: "missing_scope",
    });

    slack.listSlackBotChannels.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(getLeaveSlackChannelOptions(env)).resolves.toEqual({
      state: "error",
      code: "unknown",
    });
  });
});

describe("choosing a channel", () => {
  const actorMemberId = "member-admin";

  it("stores a channel the bot is in, with its name, and audits the change", async () => {
    db.notificationConfiguration.findUnique.mockResolvedValueOnce({
      leaveSlackChannelId: ooo.id,
      leaveSlackChannelName: ooo.name,
    });

    await expect(
      updateLeaveSlackChannel({ actorMemberId, channelId: devTest.id }, { env }),
    ).resolves.toEqual(devTest);

    expect(db.notificationConfiguration.upsert).toHaveBeenCalledWith({
      where: { id: "system" },
      create: {
        id: "system",
        leaveSlackChannelId: devTest.id,
        leaveSlackChannelName: devTest.name,
        updatedByMemberId: actorMemberId,
      },
      update: {
        leaveSlackChannelId: devTest.id,
        leaveSlackChannelName: devTest.name,
        updatedByMemberId: actorMemberId,
      },
    });
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "leave_sync.slack_channel_updated",
        before: { channelId: ooo.id, channelName: ooo.name },
        after: { channelId: devTest.id, channelName: devTest.name },
      }),
    });
  });

  it("clears the channel without asking Slack", async () => {
    await expect(
      updateLeaveSlackChannel({ actorMemberId, channelId: null }, { env: {} }),
    ).resolves.toBeNull();

    expect(slack.listSlackBotChannels).not.toHaveBeenCalled();
    expect(db.notificationConfiguration.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ leaveSlackChannelId: null, leaveSlackChannelName: null }),
      }),
    );
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ before: undefined, after: undefined }),
    });
  });

  it("refuses a channel the bot is not in, and stores nothing", async () => {
    const attempt = updateLeaveSlackChannel({ actorMemberId, channelId: "C0NOTMEMBER" }, { env });

    await expect(attempt).rejects.toBeInstanceOf(LeaveSlackChannelError);
    await expect(attempt).rejects.toMatchObject({ code: "channel_unavailable" });
    expect(db.notificationConfiguration.upsert).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it("refuses a channel while Slack is not connected", async () => {
    await expect(
      updateLeaveSlackChannel({ actorMemberId, channelId: ooo.id }, { env: {} }),
    ).rejects.toMatchObject({ code: "slack_disabled" });
    expect(slack.listSlackBotChannels).not.toHaveBeenCalled();
    expect(db.notificationConfiguration.upsert).not.toHaveBeenCalled();
  });

  it("refuses a channel it cannot check, and stores nothing", async () => {
    slack.listSlackBotChannels.mockRejectedValueOnce(
      new slack.SlackError("users.conversations failed", "missing_scope"),
    );

    await expect(
      updateLeaveSlackChannel({ actorMemberId, channelId: ooo.id }, { env }),
    ).rejects.toMatchObject({ code: "slack_unreachable" });
    expect(db.notificationConfiguration.upsert).not.toHaveBeenCalled();
  });
});
