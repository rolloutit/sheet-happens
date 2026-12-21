import { describe, expect, it, vi } from "vitest";

import {
  findSlackMessage,
  listSlackBotChannels,
  postSlackMessage,
  updateSlackMessage,
} from "./slack";

function fakeSlack(response: Response) {
  const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>) => {
    void args;
    return response;
  });
  return { fetch: fetchMock as unknown as typeof fetch, fetchMock };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const target = { botToken: "xoxb-test", channelId: "C0OOO" };

describe("Slack client", () => {
  it("posts with the bot token, without link previews, and answers the message ts", async () => {
    const slack = fakeSlack(json(200, { ok: true, ts: "1797800000.000100" }));
    await expect(postSlackMessage({ ...target, text: "hello" }, slack)).resolves.toBe(
      "1797800000.000100",
    );

    const [url, init] = slack.fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://slack.com/api/chat.postMessage");
    expect(init?.headers).toMatchObject({ Authorization: "Bearer xoxb-test" });
    expect(JSON.parse(String(init?.body))).toEqual({
      channel: "C0OOO",
      text: "hello",
      unfurl_links: false,
      unfurl_media: false,
    });
  });

  it("replies in a thread", async () => {
    const slack = fakeSlack(json(200, { ok: true, ts: "2" }));
    await postSlackMessage({ ...target, text: "note", threadTs: "1" }, slack);
    expect(JSON.parse(String(slack.fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      thread_ts: "1",
    });
  });

  it("edits a post in place", async () => {
    const slack = fakeSlack(json(200, { ok: true }));
    await updateSlackMessage({ ...target, ts: "1", text: "~gone~" }, slack);
    expect(slack.fetchMock.mock.calls[0]?.[0]).toBe("https://slack.com/api/chat.update");
    expect(JSON.parse(String(slack.fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      channel: "C0OOO",
      ts: "1",
      text: "~gone~",
    });
  });

  it("turns Slack's ok:false into an error carrying its code", async () => {
    const slack = fakeSlack(json(200, { ok: false, error: "not_in_channel" }));
    await expect(postSlackMessage({ ...target, text: "hello" }, slack)).rejects.toMatchObject({
      code: "not_in_channel",
    });
  });

  it("tags a post with its leave in the message metadata", async () => {
    const slack = fakeSlack(json(200, { ok: true, ts: "1" }));
    await postSlackMessage(
      {
        ...target,
        text: "hello",
        marker: { leaveId: "leave-1", kind: "change_note", to: "a/b/FULL" },
      },
      slack,
    );
    expect(JSON.parse(String(slack.fetchMock.mock.calls[0]?.[1]?.body)).metadata).toEqual({
      event_type: "sheet_happens_leave",
      event_payload: { leave_id: "leave-1", kind: "change_note", to: "a/b/FULL" },
    });
  });

  it("sends no metadata for an untagged post", async () => {
    const slack = fakeSlack(json(200, { ok: true, ts: "1" }));
    await postSlackMessage({ ...target, text: "hello" }, slack);
    expect(JSON.parse(String(slack.fetchMock.mock.calls[0]?.[1]?.body))).not.toHaveProperty(
      "metadata",
    );
  });

  it("refuses an answer without a message ts", async () => {
    const slack = fakeSlack(json(200, { ok: true }));
    await expect(postSlackMessage({ ...target, text: "hello" }, slack)).rejects.toMatchObject({
      code: "missing_ts",
    });
  });

  it("reports a rate limit as retryable", async () => {
    const slack = fakeSlack(json(429, {}, { "retry-after": "30" }));
    await expect(
      updateSlackMessage({ ...target, ts: "1", text: "x" }, slack),
    ).rejects.toMatchObject({ code: "ratelimited" });
  });
});

describe("finding an earlier post", () => {
  const marker = { leaveId: "leave-1", kind: "post" as const };
  const oldest = new Date("2026-12-21T08:55:00.000Z");
  const tagged = (ts: string, payload: Record<string, string>) => ({
    ts,
    metadata: { event_type: "sheet_happens_leave", event_payload: payload },
  });

  it("reads the channel history as form fields, with metadata, since the given time", async () => {
    const slack = fakeSlack(json(200, { ok: true, messages: [] }));
    await findSlackMessage({ ...target, marker, oldest }, slack);

    const [url, init] = slack.fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://slack.com/api/conversations.history");
    expect(init?.headers).toMatchObject({ "Content-Type": "application/x-www-form-urlencoded" });
    const form = new URLSearchParams(String(init?.body));
    expect(Object.fromEntries(form)).toEqual({
      channel: "C0OOO",
      oldest: "1797843300.000000",
      include_all_metadata: "true",
      limit: "200",
    });
  });

  it("answers the ts of the message carrying the same leave and kind", async () => {
    const slack = fakeSlack(
      json(200, {
        ok: true,
        messages: [
          { ts: "1", text: "someone else" },
          tagged("2", { leave_id: "leave-2", kind: "post" }),
          tagged("3", { leave_id: "leave-1", kind: "change_note", to: "x" }),
          tagged("4", { leave_id: "leave-1", kind: "post" }),
        ],
      }),
    );
    await expect(findSlackMessage({ ...target, marker, oldest }, slack)).resolves.toBe("4");
  });

  it("answers null when no message carries the leave", async () => {
    const slack = fakeSlack(
      json(200, { ok: true, messages: [tagged("2", { leave_id: "leave-2", kind: "post" })] }),
    );
    await expect(findSlackMessage({ ...target, marker, oldest }, slack)).resolves.toBeNull();
  });

  it("ignores a message whose metadata has another event type", async () => {
    const slack = fakeSlack(
      json(200, {
        ok: true,
        messages: [
          {
            ts: "9",
            metadata: {
              event_type: "other_app",
              event_payload: { leave_id: "leave-1", kind: "post" },
            },
          },
        ],
      }),
    );
    await expect(findSlackMessage({ ...target, marker, oldest }, slack)).resolves.toBeNull();
  });

  it("matches a change note only for the same new dates", async () => {
    const note = {
      leaveId: "leave-1",
      kind: "change_note" as const,
      to: "2027-01-04/2027-01-08/FULL",
    };
    const slack = fakeSlack(
      json(200, {
        ok: true,
        messages: [
          tagged("5", {
            leave_id: "leave-1",
            kind: "change_note",
            to: "2027-01-04/2027-01-05/FULL",
          }),
        ],
      }),
    );
    await expect(
      findSlackMessage({ ...target, marker: note, oldest, threadTs: "1" }, slack),
    ).resolves.toBeNull();
  });

  it("reads a thread's replies when given a thread", async () => {
    const slack = fakeSlack(json(200, { ok: true, messages: [] }));
    await findSlackMessage({ ...target, marker, oldest, threadTs: "1" }, slack);
    const [url, init] = slack.fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://slack.com/api/conversations.replies");
    expect(new URLSearchParams(String(init?.body)).get("ts")).toBe("1");
  });

  it("reports a missing history scope with Slack's code", async () => {
    const slack = fakeSlack(json(200, { ok: false, error: "missing_scope" }));
    await expect(findSlackMessage({ ...target, marker, oldest }, slack)).rejects.toMatchObject({
      code: "missing_scope",
    });
  });
});

describe("listing the bot's channels", () => {
  function pages(...bodies: unknown[]) {
    const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>) => {
      void args;
      return json(200, bodies[fetchMock.mock.calls.length - 1]);
    });
    return { fetch: fetchMock as unknown as typeof fetch, fetchMock };
  }

  it("asks for the bot's own public and private channels as form fields", async () => {
    const slack = pages({ ok: true, channels: [] });
    await listSlackBotChannels({ botToken: "xoxb-test" }, slack);

    const [url, init] = slack.fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://slack.com/api/users.conversations");
    expect(init?.headers).toMatchObject({ Authorization: "Bearer xoxb-test" });
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
      types: "public_channel,private_channel",
      exclude_archived: "true",
      limit: "200",
    });
  });

  it("follows the cursor and answers every channel sorted by name", async () => {
    const slack = pages(
      {
        ok: true,
        channels: [{ id: "C2", name: "ooo", is_private: false }],
        response_metadata: { next_cursor: "page-2" },
      },
      {
        ok: true,
        channels: [{ id: "G1", name: "ooo-dev-test", is_private: true }, { id: 7 }],
        response_metadata: { next_cursor: "" },
      },
    );

    await expect(listSlackBotChannels({ botToken: "xoxb-test" }, slack)).resolves.toEqual([
      { id: "C2", name: "ooo", isPrivate: false },
      { id: "G1", name: "ooo-dev-test", isPrivate: true },
    ]);
    const second = new URLSearchParams(String(slack.fetchMock.mock.calls[1]?.[1]?.body));
    expect(second.get("cursor")).toBe("page-2");
  });

  it("stops after ten pages instead of looping on a cursor that never ends", async () => {
    const page = { ok: true, channels: [], response_metadata: { next_cursor: "again" } };
    const slack = pages(...Array.from({ length: 12 }, () => page));

    await expect(listSlackBotChannels({ botToken: "xoxb-test" }, slack)).resolves.toEqual([]);
    expect(slack.fetchMock).toHaveBeenCalledTimes(10);
  });

  it("throws Slack's code when a scope is missing", async () => {
    const slack = fakeSlack(json(200, { ok: false, error: "missing_scope" }));
    await expect(listSlackBotChannels({ botToken: "xoxb-test" }, slack)).rejects.toMatchObject({
      code: "missing_scope",
    });
  });
});
