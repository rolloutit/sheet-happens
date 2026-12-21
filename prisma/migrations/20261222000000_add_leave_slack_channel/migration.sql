-- The Slack channel leave is announced in becomes an admin setting instead of an environment
-- variable. Null keeps Slack posts off until an admin picks a channel.
ALTER TABLE "notification_configuration"
  ADD COLUMN "leave_slack_channel_id" VARCHAR(32),
  ADD COLUMN "leave_slack_channel_name" VARCHAR(80);
