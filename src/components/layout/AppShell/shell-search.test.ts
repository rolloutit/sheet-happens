import { afterEach, describe, expect, it, vi } from "vitest";

import { searchShellData } from "./shell-search";

const t = (key: string, values?: Record<string, string | number>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;

const respondWith = (groups: unknown[], ok = true) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => ({ groups }) })),
  );

const run = (query: string, isAdmin = false) =>
  searchShellData({ query, isAdmin, t, signal: new AbortController().signal });

const person = {
  type: "person",
  total: 7,
  moreHref: "/admin/people?q=le",
  items: [
    { id: "1", title: "Lena", subtitle: "lena@example.com", hint: "in the note", href: "/x" },
  ],
};

describe("searchShellData", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the text in the body, never in the address", async () => {
    respondWith([]);
    await run("lena");

    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe("/api/search");
    expect(init).toMatchObject({ method: "POST", body: JSON.stringify({ query: "lena" }) });
  });

  it("asks for nothing on a single letter", async () => {
    respondWith([]);
    expect(await run("l", true)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("turns a group into rows, with the way to the rest as the last one", async () => {
    respondWith([person]);
    const items = await run("le");

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: "data:person:1",
      label: "Lena",
      description: "lena@example.com · in the note",
      href: "/x",
    });
    expect(items[1]).toMatchObject({ href: "/admin/people?q=le", onward: true });
    expect(items[1]?.group).toBe(items[0]?.group);
  });

  it("offers the audit log to an admin only", async () => {
    respondWith([]);

    expect(await run("lena & co")).toEqual([]);
    expect(await run("lena & co", true)).toEqual([
      expect.objectContaining({ href: "/admin/audit?q=lena+%26+co", onward: true }),
    ]);
  });

  it("rejects when the server refuses", async () => {
    respondWith([], false);
    await expect(run("lena")).rejects.toThrow();
  });
});
