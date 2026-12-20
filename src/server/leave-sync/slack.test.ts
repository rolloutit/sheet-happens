import { describe, expect, it, vi } from "vitest";

import { postSlackMessage, updateSlackMessage } from "./slack";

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

  it("reports a rate limit as retryable", async () => {
    const slack = fakeSlack(json(429, {}, { "retry-after": "30" }));
    await expect(
      updateSlackMessage({ ...target, ts: "1", text: "x" }, slack),
    ).rejects.toMatchObject({ code: "ratelimited" });
  });
});
