import { describe, expect, it } from "vitest";

import { getLeaveSyncConfig, isWorkspaceEmail, parseServiceAccountKey } from "./config";

const key = JSON.stringify({
  type: "service_account",
  client_email: "leave-calendar-sync@example.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n",
});

describe("leave sync configuration", () => {
  it("keeps every channel off until it is configured, and posts in English by default", () => {
    expect(getLeaveSyncConfig({})).toEqual({
      googleCalendar: { state: "disabled" },
      slack: { state: "disabled" },
      locale: "en",
    });
  });

  it("enables Google Calendar with a key and the sign-in domains as the Workspace", () => {
    const config = getLeaveSyncConfig({
      LEAVE_SYNC_GOOGLE_SERVICE_ACCOUNT_KEY: key,
      AUTH_GOOGLE_ALLOWED_DOMAINS: "Example.com, other.test",
    });
    expect(config.googleCalendar).toEqual({
      state: "enabled",
      serviceAccount: {
        clientEmail: "leave-calendar-sync@example.iam.gserviceaccount.com",
        privateKey: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
      },
      domains: ["example.com", "other.test"],
    });
  });

  it("prefers its own domain list and reads a base64 key", () => {
    const config = getLeaveSyncConfig({
      LEAVE_SYNC_GOOGLE_SERVICE_ACCOUNT_KEY: Buffer.from(key).toString("base64"),
      LEAVE_SYNC_GOOGLE_DOMAINS: "workspace.test",
      AUTH_GOOGLE_ALLOWED_DOMAINS: "example.com",
    });
    expect(config.googleCalendar).toMatchObject({ state: "enabled", domains: ["workspace.test"] });
  });

  it("reports a key that is not a service account key, or a missing domain, as invalid", () => {
    expect(
      getLeaveSyncConfig({ LEAVE_SYNC_GOOGLE_SERVICE_ACCOUNT_KEY: "not a key" }).googleCalendar
        .state,
    ).toBe("invalid");
    expect(
      getLeaveSyncConfig({ LEAVE_SYNC_GOOGLE_SERVICE_ACCOUNT_KEY: key }).googleCalendar.state,
    ).toBe("invalid");
  });

  it("turns Slack on with a bot token and an admin-chosen channel", () => {
    expect(getLeaveSyncConfig({ LEAVE_SYNC_SLACK_BOT_TOKEN: "xoxb-1" }).slack).toEqual({
      state: "noChannel",
      botToken: "xoxb-1",
    });
    expect(getLeaveSyncConfig({ LEAVE_SYNC_SLACK_BOT_TOKEN: "xoxb-1" }, "C1").slack).toEqual({
      state: "enabled",
      botToken: "xoxb-1",
      channelId: "C1",
    });
    expect(getLeaveSyncConfig({ LEAVE_SYNC_SLACK_BOT_TOKEN: " xoxb-1 " }, "  ").slack.state).toBe(
      "noChannel",
    );
  });

  it("keeps Slack off without a bot token, even with a stored channel", () => {
    expect(getLeaveSyncConfig({}, "C1").slack).toEqual({ state: "disabled" });
    expect(getLeaveSyncConfig({ LEAVE_SYNC_SLACK_BOT_TOKEN: "xoxp-1" }, "C1").slack.state).toBe(
      "invalid",
    );
  });

  it("no longer reads the channel from the environment", () => {
    expect(
      getLeaveSyncConfig({
        LEAVE_SYNC_SLACK_BOT_TOKEN: "xoxb-1",
        LEAVE_SYNC_SLACK_CHANNEL_ID: "C1",
      }).slack.state,
    ).toBe("noChannel");
  });

  it("accepts Hungarian as the channel language", () => {
    expect(getLeaveSyncConfig({ LEAVE_SYNC_LOCALE: "hu" }).locale).toBe("hu");
    expect(getLeaveSyncConfig({ LEAVE_SYNC_LOCALE: "de" }).locale).toBe("en");
  });
});

describe("service account key and Workspace emails", () => {
  it("rejects JSON without the key fields", () => {
    expect(parseServiceAccountKey('{"client_email":"a@b"}')).toBeNull();
  });

  it("matches the email's domain, case-insensitively", () => {
    expect(isWorkspaceEmail("Anna@Example.com", ["example.com"])).toBe(true);
    expect(isWorkspaceEmail("anna@gmail.com", ["example.com"])).toBe(false);
  });
});
