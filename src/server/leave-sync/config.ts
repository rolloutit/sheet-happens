import { resolveLocale, type AppLocale } from "@/src/i18n/locales";

/**
 * Which external channels the leave sync publishes to.
 *
 * The credentials come from the environment; the Slack channel is an admin setting stored in the
 * database (Settings → Notifications), so it can differ per deployment without a redeploy. Each
 * channel is off until it is fully set up, and a half-configured channel is reported as such
 * rather than half-working: the system check shows it and the processor leaves it alone.
 */

type LeaveSyncEnv = Record<string, string | undefined>;

export type GoogleServiceAccount = {
  clientEmail: string;
  privateKey: string;
};

export type GoogleCalendarSyncConfig =
  | { state: "disabled" }
  | { state: "invalid"; problem: string }
  | {
      state: "enabled";
      serviceAccount: GoogleServiceAccount;
      /** Only members whose email is in one of these domains have a Workspace calendar to write. */
      domains: string[];
    };

export type SlackSyncConfig =
  | { state: "disabled" }
  | { state: "invalid"; problem: string }
  /** The token is set, but no admin has chosen a channel yet. */
  | { state: "noChannel"; botToken: string }
  | { state: "enabled"; botToken: string; channelId: string };

export type LeaveSyncConfig = {
  googleCalendar: GoogleCalendarSyncConfig;
  slack: SlackSyncConfig;
  /** The language of what the channels show: the Slack posts and the calendar's decline message. */
  locale: AppLocale;
};

export const LEAVE_SYNC_ENV = {
  googleKey: "LEAVE_SYNC_GOOGLE_SERVICE_ACCOUNT_KEY",
  googleDomains: "LEAVE_SYNC_GOOGLE_DOMAINS",
  slackToken: "LEAVE_SYNC_SLACK_BOT_TOKEN",
  locale: "LEAVE_SYNC_LOCALE",
} as const;

/**
 * The configuration from the environment and the stored Slack channel. Pure, so tests pass both;
 * `resolveLeaveSyncConfig` reads the channel from the database.
 */
export function getLeaveSyncConfig(
  env: LeaveSyncEnv = process.env,
  slackChannelId: string | null = null,
): LeaveSyncConfig {
  return {
    googleCalendar: readGoogleCalendarConfig(env),
    slack: readSlackConfig(env, slackChannelId),
    locale: resolveLocale(normalize(env[LEAVE_SYNC_ENV.locale])) ?? "en",
  };
}

function readGoogleCalendarConfig(env: LeaveSyncEnv): GoogleCalendarSyncConfig {
  const rawKey = normalize(env[LEAVE_SYNC_ENV.googleKey]);
  if (!rawKey) return { state: "disabled" };

  const serviceAccount = parseServiceAccountKey(rawKey);
  if (!serviceAccount) {
    return {
      state: "invalid",
      problem: `${LEAVE_SYNC_ENV.googleKey} is not a service account JSON key (raw or base64).`,
    };
  }

  // The Workspace domains default to the ones Google sign-in already trusts.
  const domains = parseDomains(
    normalize(env[LEAVE_SYNC_ENV.googleDomains]) ?? normalize(env.AUTH_GOOGLE_ALLOWED_DOMAINS),
  );
  if (domains.length === 0) {
    return {
      state: "invalid",
      problem: `Set ${LEAVE_SYNC_ENV.googleDomains} (or AUTH_GOOGLE_ALLOWED_DOMAINS) to the Workspace domain.`,
    };
  }

  return { state: "enabled", serviceAccount, domains };
}

function readSlackConfig(env: LeaveSyncEnv, slackChannelId: string | null): SlackSyncConfig {
  const botToken = normalize(env[LEAVE_SYNC_ENV.slackToken]);
  // A stored channel without a token stays off: the token is what turns Slack on.
  if (!botToken) return { state: "disabled" };
  if (!botToken.startsWith("xoxb-")) {
    return {
      state: "invalid",
      problem: `${LEAVE_SYNC_ENV.slackToken} must be a bot token (xoxb-…).`,
    };
  }
  const channelId = normalize(slackChannelId ?? undefined);
  if (!channelId) return { state: "noChannel", botToken };
  return { state: "enabled", botToken, channelId };
}

/** Accepts the downloaded JSON key as is, or base64-encoded so it fits a single-line variable. */
export function parseServiceAccountKey(raw: string): GoogleServiceAccount | null {
  const candidates = [raw];
  if (!raw.trimStart().startsWith("{")) {
    candidates.push(Buffer.from(raw, "base64").toString("utf8"));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed !== "object" || parsed === null) continue;
      const record = parsed as Record<string, unknown>;
      const clientEmail = record.client_email;
      const privateKey = record.private_key;
      if (typeof clientEmail === "string" && typeof privateKey === "string") {
        // A key pasted through some dashboards arrives with its newlines escaped.
        return { clientEmail, privateKey: privateKey.replaceAll("\\n", "\n") };
      }
    } catch {
      // Not this encoding; try the next one.
    }
  }

  return null;
}

/** True when the member's email lives in one of the Workspace domains. */
export function isWorkspaceEmail(email: string, domains: string[]) {
  const domain = email.split("@").at(-1)?.toLowerCase();
  return Boolean(domain && domains.includes(domain));
}

function parseDomains(value: string | null) {
  return (value ?? "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
}

function normalize(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}
