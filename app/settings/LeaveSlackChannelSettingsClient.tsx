"use client";

import { Hash, Lock, MessageSquare, Save } from "lucide-react";
import { useActionState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/src/components/ui/Button";
import type { LeaveSlackChannelOptions, LeaveSlackChannelSetting } from "@/src/server/leave-sync";
import { updateLeaveSlackChannelAction } from "./actions";
import type { NotificationSettingsActionState } from "./actions.types";

const initialState: NotificationSettingsActionState = { status: "idle", message: "" };

export type LeaveSlackChannelView = {
  current: LeaveSlackChannelSetting;
  options: LeaveSlackChannelOptions;
};

/**
 * Where recorded leave is announced in Slack. The list is the channels the bot has been invited
 * to, read from Slack when the page loads, so inviting the bot is how a channel becomes choosable.
 */
export function LeaveSlackChannelSettingsClient({ current, options }: LeaveSlackChannelView) {
  const t = useTranslations("Settings.notifications.leaveSlack");
  const [state, action, pending] = useActionState(updateLeaveSlackChannelAction, initialState);

  const channels = options.state === "ok" ? options.channels : [];
  // A stored channel the bot has since left still shows, so saving the form never moves it silently.
  const currentMissing = current && !channels.some((channel) => channel.id === current.id);
  const canChoose = options.state === "ok";

  return (
    <form action={action} className="grid gap-4 border-t border-border pt-6">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-accent-soft text-accent">
          <MessageSquare className="size-4" aria-hidden="true" />
        </span>
        <div>
          <h3 className="font-semibold">{t("title")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{t("description")}</p>
        </div>
      </div>

      {options.state === "ok" ? (
        <label className="grid gap-2 text-sm font-semibold">
          {t("channel")}
          <select
            name="channelId"
            defaultValue={current?.id ?? ""}
            className="h-11 min-w-0 rounded-[var(--radius-md)] border border-border bg-background px-3 text-sm"
          >
            <option value="">{t("none")}</option>
            {currentMissing ? (
              <option value={current.id}>
                {t("notMember", { channel: current.name ? `#${current.name}` : current.id })}
              </option>
            ) : null}
            {channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {channel.isPrivate ? `🔒 ${channel.name}` : `# ${channel.name}`}
              </option>
            ))}
          </select>
          <span className="flex items-start gap-1.5 text-xs font-normal text-muted-foreground">
            <Hash className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {channels.length === 0 ? t("noChannels") : t("hint")}
          </span>
        </label>
      ) : (
        <p className="flex items-start gap-2 rounded-[var(--radius-md)] bg-muted px-4 py-3 text-sm text-muted-foreground">
          <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {options.state === "error"
            ? t("slackError", { code: options.code })
            : options.state === "invalid"
              ? t("slackInvalid")
              : t("slackDisabled")}
        </p>
      )}

      {state.status !== "idle" ? (
        <p
          className={state.status === "error" ? "text-sm text-destructive" : "text-sm text-success"}
          role="status"
        >
          {state.message}
        </p>
      ) : null}
      {canChoose ? (
        <div className="flex justify-end">
          <Button type="submit" icon={Save} loading={pending} variant="soft">
            {t("save")}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
