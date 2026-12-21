/**
 * The Slack Web API calls the #ooo channel needs, with a bot token: `chat:write` to post and edit,
 * and optionally `channels:history` to find a post again whose answer was lost.
 *
 * A bot token rather than an incoming webhook because a webhook post cannot be edited later, and
 * a changed or cancelled leave has to change its post.
 */

const SLACK_API = "https://slack.com/api";
const REQUEST_TIMEOUT_MS = 10_000;

export type SlackDeps = {
  fetch?: typeof fetch;
};

export class SlackError extends Error {
  constructor(
    message: string,
    /** Slack's own error code, e.g. `not_in_channel` or `ratelimited`. */
    readonly code: string,
  ) {
    super(message);
    this.name = "SlackError";
  }
}

type SlackTarget = { botToken: string; channelId: string };

/**
 * Which leave a message belongs to, stored as Slack message metadata. It is invisible in the
 * channel and lets a retry recognise a message it already posted.
 */
export type SlackMessageMarker = {
  leaveId: string;
  kind: "post" | "change_note";
  /** For a change note: the dates it announced, so a later change gets a note of its own. */
  to?: string;
};

const MARKER_EVENT_TYPE = "sheet_happens_leave";

/** Posts a message, or a reply when `threadTs` is given; answers the new message's `ts`. */
export async function postSlackMessage(
  input: SlackTarget & { text: string; threadTs?: string; marker?: SlackMessageMarker },
  deps: SlackDeps = {},
) {
  const body = await callSlack(
    input.botToken,
    "chat.postMessage",
    {
      channel: input.channelId,
      text: input.text,
      unfurl_links: false,
      unfurl_media: false,
      ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
      ...(input.marker
        ? {
            metadata: { event_type: MARKER_EVENT_TYPE, event_payload: markerPayload(input.marker) },
          }
        : {}),
    },
    deps,
  );
  if (typeof body.ts !== "string") {
    throw new SlackError("chat.postMessage answered without a message ts.", "missing_ts");
  }
  return body.ts;
}

export async function updateSlackMessage(
  input: SlackTarget & { ts: string; text: string },
  deps: SlackDeps = {},
) {
  await callSlack(
    input.botToken,
    "chat.update",
    { channel: input.channelId, ts: input.ts, text: input.text },
    deps,
  );
}

/**
 * Finds a message with the given marker posted since `oldest`: in the channel, or among the
 * replies of `threadTs`. Answers its `ts`, or null when there is none. Needs `channels:history`
 * (`groups:history` for a private channel); without it Slack answers `missing_scope`.
 */
export async function findSlackMessage(
  input: SlackTarget & { marker: SlackMessageMarker; oldest: Date; threadTs?: string },
  deps: SlackDeps = {},
) {
  const wanted = markerPayload(input.marker);
  const body = await callSlack(
    input.botToken,
    input.threadTs ? "conversations.replies" : "conversations.history",
    {
      channel: input.channelId,
      ...(input.threadTs ? { ts: input.threadTs } : {}),
      oldest: (input.oldest.getTime() / 1000).toFixed(6),
      include_all_metadata: "true",
      limit: "200",
    },
    deps,
    // Slack's read methods take form fields only; JSON bodies are for the write methods.
    "form",
  );
  const messages = Array.isArray(body.messages) ? (body.messages as SlackMessage[]) : [];
  const match = messages.find(
    (message) =>
      message.metadata?.event_type === MARKER_EVENT_TYPE &&
      Object.entries(wanted).every(
        ([key, value]) => message.metadata?.event_payload?.[key] === value,
      ),
  );
  return typeof match?.ts === "string" ? match.ts : null;
}

type SlackMessage = {
  ts?: unknown;
  metadata?: { event_type?: unknown; event_payload?: Record<string, unknown> };
};

function markerPayload(marker: SlackMessageMarker): Record<string, string> {
  return {
    leave_id: marker.leaveId,
    kind: marker.kind,
    ...(marker.to ? { to: marker.to } : {}),
  };
}

export type SlackChannel = { id: string; name: string; isPrivate: boolean };

/**
 * The channels the bot is a member of, public and private, sorted by name. These are the only
 * channels it can post in, so they are the only ones an admin is offered. Needs the
 * `channels:read` and `groups:read` scopes.
 */
export async function listSlackBotChannels(input: { botToken: string }, deps: SlackDeps = {}) {
  const channels: SlackChannel[] = [];
  let cursor = "";
  // A workspace with more than 2000 bot channels is not one this app serves; stop rather than loop.
  for (let page = 0; page < 10; page += 1) {
    const body = await callSlack(
      input.botToken,
      "users.conversations",
      {
        types: "public_channel,private_channel",
        exclude_archived: "true",
        limit: "200",
        ...(cursor ? { cursor } : {}),
      },
      deps,
      "form",
    );
    for (const entry of Array.isArray(body.channels) ? body.channels : []) {
      const record = entry as Record<string, unknown>;
      if (typeof record.id === "string" && typeof record.name === "string") {
        channels.push({ id: record.id, name: record.name, isPrivate: record.is_private === true });
      }
    }
    const metadata = body.response_metadata as { next_cursor?: unknown } | undefined;
    cursor = typeof metadata?.next_cursor === "string" ? metadata.next_cursor : "";
    if (!cursor) break;
  }
  return channels.sort((a, b) => a.name.localeCompare(b.name));
}

async function callSlack(
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
  deps: SlackDeps,
  encoding: "json" | "form" = "json",
) {
  const response = await (deps.fetch ?? fetch)(`${SLACK_API}/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${botToken}`,
      "Content-Type":
        encoding === "json"
          ? "application/json; charset=utf-8"
          : "application/x-www-form-urlencoded",
    },
    body:
      encoding === "json"
        ? JSON.stringify(payload)
        : new URLSearchParams(payload as Record<string, string>).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (response.status === 429) {
    throw new SlackError(
      `Slack ${method} was rate limited (retry after ${response.headers.get("retry-after") ?? "?"}s).`,
      "ratelimited",
    );
  }

  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  // Slack answers 200 with `ok: false` for application errors.
  if (!response.ok || body.ok !== true) {
    const code = typeof body.error === "string" ? body.error : `http_${response.status}`;
    throw new SlackError(`Slack ${method} failed: ${code}`, code);
  }
  return body;
}
