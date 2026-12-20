/**
 * The three Slack Web API calls the #ooo channel needs, with a bot token (`chat:write`).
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

/** Posts a message, or a reply when `threadTs` is given; answers the new message's `ts`. */
export async function postSlackMessage(
  input: SlackTarget & { text: string; threadTs?: string },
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

async function callSlack(
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
  deps: SlackDeps,
) {
  const response = await (deps.fetch ?? fetch)(`${SLACK_API}/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${botToken}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(payload),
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
