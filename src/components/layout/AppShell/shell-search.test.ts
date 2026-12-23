import { afterEach, describe, expect, it, vi } from "vitest";

import { loadInside, loadRecentItems, searchShellData } from "./shell-search";

const t = (key: string, values?: Record<string, string | number>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;

const respondWithBody = (body: object, ok = true) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body })),
  );
const respondWith = (groups: unknown[], ok = true) => respondWithBody({ groups }, ok);

const run = (query: string, isAdmin = false, canLog = true) =>
  searchShellData({ query, isAdmin, canLog, t, signal: new AbortController().signal });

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

  it("puts what a line would log above the results, and why it cannot be logged", async () => {
    const entry = {
      projectId: "p1",
      description: "Code review",
      durationMinutes: 150,
      localDate: "2026-12-23",
    };
    const rows = [
      { title: "Code review", subtitle: "2.5 h · Atlas · today", entry },
      { title: "This week is closed.", entry: null },
    ];
    respondWithBody({ groups: [person], entries: rows });

    const [first, second, third] = await run("2h30 atlas code review");
    expect(first).toMatchObject({ label: "Code review", entry, disabled: false });
    expect(second).toMatchObject({ label: "This week is closed.", disabled: true });
    expect(second?.shortcut).toBeUndefined();
    expect(third).toMatchObject({ label: "Lena" });
    // Nothing on the page could save it.
    expect((await run("2h30 atlas code review", false, false))[0]).toMatchObject({ label: "Lena" });
  });

  it("leaves the audit log out under a line to log, so Enter on a blocked one stays put", async () => {
    respondWithBody({ groups: [], entries: [{ title: "Type what you did.", entry: null }] });

    expect(await run("2h30 atlas", true)).toEqual([expect.objectContaining({ disabled: true })]);
  });

  it("offers the audit log to an admin only", async () => {
    respondWith([]);

    expect(await run("lena & co")).toEqual([]);
    expect(await run("lena & co", true)).toEqual([
      expect.objectContaining({ href: "/admin/audit?q=lena+%26+co", onward: true }),
    ]);
  });

  it("knows what can be stepped into and what can be remembered", async () => {
    const row = { id: "1", title: "Lena", href: "/x" };
    respondWith([
      person,
      ...["payslip", "time-entry"].map((type) => ({ type, total: 1, items: [row] })),
    ]);
    const items = await run("le");

    expect(
      items.map((item) => [Boolean(item.hasInside), "record" in item ? item.record : undefined]),
    ).toEqual([
      [true, { type: "person", id: "1" }],
      // The way to the whole list is no record.
      [false, undefined],
      [false, { type: "payslip", id: "1" }],
      [false, undefined],
    ]);
  });

  it("rejects when the server refuses", async () => {
    respondWith([], false);
    await expect(run("lena")).rejects.toThrow();
  });
});

describe("loadRecentItems", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends types and ids, and says of each row what it is", async () => {
    const record = { type: "rate", id: "1" } as const;
    respondWithBody({ records: [{ ...record, title: "Lena", href: "/admin/rates?member=1" }] });

    expect(await loadRecentItems([record], t, new AbortController().signal)).toEqual([
      expect.objectContaining({
        label: "Lena",
        description: "command.dataGroups.rate",
        group: "command.recent",
        record,
      }),
    ]);
    expect(vi.mocked(fetch).mock.calls[0]![1]?.body).toBe(JSON.stringify({ records: [record] }));
  });
});

describe("loadInside", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lists the pages under the name, each remembered as the person, then the projects", async () => {
    const record = { type: "person", id: "1" } as const;
    respondWithBody({
      links: [{ kind: "rates", href: "/admin/rates?member=1" }],
      groups: [{ type: "project", total: 1, items: [{ id: "p", title: "Atlas", href: "/p" }] }],
    });
    const items = await loadInside({ label: "Lena", record }, t, new AbortController().signal);

    expect(items).toEqual([
      expect.objectContaining({ label: "command.inside.rates", group: "Lena", record }),
      expect.objectContaining({ label: "Atlas", hasInside: true }),
    ]);
  });
});
