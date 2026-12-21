import { prisma } from "@/src/server/db/client";

import { getLeaveSyncConfig, LEAVE_SYNC_ENV, type LeaveSyncConfig } from "./config";
import { listSlackBotChannels, SlackError, type SlackChannel, type SlackDeps } from "./slack";

/**
 * The admin-chosen Slack channel for leave announcements. It lives on the system configuration
 * row, so each deployment (prod, dev, a PR environment) picks its own channel without a redeploy,
 * and no deployment posts anywhere until an admin has chosen one.
 */

export type LeaveSlackChannelSetting = { id: string; name: string | null } | null;

export type LeaveSlackChannelOptions =
  | { state: "disabled" }
  | { state: "invalid" }
  | { state: "ok"; channels: SlackChannel[] }
  | { state: "error"; code: string };

export class LeaveSlackChannelError extends Error {
  constructor(
    message: string,
    readonly code: "slack_disabled" | "channel_unavailable" | "slack_unreachable",
  ) {
    super(message);
    this.name = "LeaveSlackChannelError";
  }
}

type SettingsDb = Pick<typeof prisma, "notificationConfiguration" | "$transaction">;

export async function getLeaveSlackChannelSetting(
  db: Pick<typeof prisma, "notificationConfiguration"> = prisma,
): Promise<LeaveSlackChannelSetting> {
  const row = await db.notificationConfiguration.findUnique({
    where: { id: "system" },
    select: { leaveSlackChannelId: true, leaveSlackChannelName: true },
  });
  return row?.leaveSlackChannelId
    ? { id: row.leaveSlackChannelId, name: row.leaveSlackChannelName }
    : null;
}

/** The environment's credentials plus the stored channel: what a sync tick runs with. */
export async function resolveLeaveSyncConfig(
  env: Record<string, string | undefined> = process.env,
  db: Pick<typeof prisma, "notificationConfiguration"> = prisma,
): Promise<LeaveSyncConfig> {
  const setting = await getLeaveSlackChannelSetting(db);
  return getLeaveSyncConfig(env, setting?.id ?? null);
}

/** The channels an admin can choose from: the ones the bot has been invited to. */
export async function getLeaveSlackChannelOptions(
  env: Record<string, string | undefined> = process.env,
  deps: SlackDeps = {},
): Promise<LeaveSlackChannelOptions> {
  const slack = getLeaveSyncConfig(env).slack;
  if (slack.state === "disabled") return { state: "disabled" };
  if (slack.state === "invalid") return { state: "invalid" };
  try {
    return {
      state: "ok",
      channels: await listSlackBotChannels({ botToken: slack.botToken }, deps),
    };
  } catch (error) {
    return { state: "error", code: error instanceof SlackError ? error.code : "unknown" };
  }
}

/**
 * Stores the channel, or clears it with `channelId: null`. A channel is accepted only if the bot is
 * in it right now, checked against Slack, so a typo or a channel the bot cannot post in never
 * becomes the setting. Changes only new posts: an existing post keeps living in its own channel.
 */
export async function updateLeaveSlackChannel(
  input: {
    actorMemberId: string;
    channelId: string | null;
    requestMetadata?: {
      requestId?: string | null;
      ipAddress?: string | null;
      userAgent?: string | null;
    };
  },
  deps: { env?: Record<string, string | undefined>; slack?: SlackDeps; db?: SettingsDb } = {},
) {
  const db = deps.db ?? prisma;
  let channel: SlackChannel | null = null;

  if (input.channelId) {
    const slack = getLeaveSyncConfig(deps.env ?? process.env).slack;
    if (slack.state === "disabled" || slack.state === "invalid") {
      throw new LeaveSlackChannelError(
        `Set a valid ${LEAVE_SYNC_ENV.slackToken} before choosing a channel.`,
        "slack_disabled",
      );
    }
    let channels: SlackChannel[];
    try {
      channels = await listSlackBotChannels({ botToken: slack.botToken }, deps.slack);
    } catch (error) {
      throw new LeaveSlackChannelError(
        `Slack could not list the bot's channels: ${error instanceof Error ? error.message : error}`,
        "slack_unreachable",
      );
    }
    channel = channels.find((candidate) => candidate.id === input.channelId) ?? null;
    if (!channel) {
      throw new LeaveSlackChannelError(
        "The bot is not a member of that channel.",
        "channel_unavailable",
      );
    }
  }

  await db.$transaction(async (tx) => {
    const before = await tx.notificationConfiguration.findUnique({
      where: { id: "system" },
      select: { leaveSlackChannelId: true, leaveSlackChannelName: true },
    });
    const values = {
      leaveSlackChannelId: channel?.id ?? null,
      leaveSlackChannelName: channel?.name ?? null,
      updatedByMemberId: input.actorMemberId,
    };
    await tx.notificationConfiguration.upsert({
      where: { id: "system" },
      create: { id: "system", ...values },
      update: values,
    });
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "leave_sync.slack_channel_updated",
        targetType: "notification_configuration",
        targetId: "system",
        before: before?.leaveSlackChannelId
          ? { channelId: before.leaveSlackChannelId, channelName: before.leaveSlackChannelName }
          : undefined,
        after: channel ? { channelId: channel.id, channelName: channel.name } : undefined,
        requestId: input.requestMetadata?.requestId,
        ipAddress: input.requestMetadata?.ipAddress,
        userAgent: input.requestMetadata?.userAgent,
      },
    });
  });

  return channel;
}
