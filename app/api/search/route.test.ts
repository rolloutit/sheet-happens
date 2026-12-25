import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";

const requireActiveAppMemberForAction = vi.fn();
const hasAdminAccess = vi.fn();
const searchData = vi.fn();
const findRecords = vi.fn();
const findQuickEntryRows = vi.fn();
const lookInside = vi.fn();
const check = vi.fn();

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/src/server/auth/app-access", () => ({
  requireActiveAppMemberForAction: () => requireActiveAppMemberForAction(),
  hasAdminAccess: (access: unknown) => hasAdminAccess(access),
}));
vi.mock("@/src/server/search", async () => ({
  ...(await vi.importActual<object>("@/src/server/search/types")),
  MAX_RECORDS: 10,
  searchData: (input: unknown) => searchData(input),
  findRecords: (input: unknown) => findRecords(input),
  findQuickEntryRows: (input: unknown) => findQuickEntryRows(input),
  lookInside: (input: unknown) => lookInside(input),
  searchRateLimit: { check: (key: string) => check(key) },
}));

const { POST } = await import("./route");

const post = (body: unknown) =>
  POST(
    new Request("http://localhost/api/search", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

describe("POST /api/search", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireActiveAppMemberForAction.mockResolvedValue({
      member: { id: "member-1", currentProfile: "CONTRACTOR" },
    });
    hasAdminAccess.mockReturnValue(false);
    check.mockReturnValue({ allowed: true });
    searchData.mockResolvedValue([]);
    findQuickEntryRows.mockResolvedValue([]);
  });

  it("searches as the session's member, whatever the body claims", async () => {
    const response = await post({
      query: "  lena ",
      isAdmin: true,
      memberId: "member-2",
      viewer: { isAdmin: true },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ groups: [] });
    expect(searchData).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "lena",
        locale: "en",
        viewer: { memberId: "member-1", isAdmin: false, profile: "CONTRACTOR" },
      }),
    );
  });

  const viewer = { memberId: "member-1", isAdmin: false, profile: "CONTRACTOR" };

  it("reads a line to log whole, and only as the session's member", async () => {
    const entries = [{ title: "Code review", entry: null }];
    findQuickEntryRows.mockResolvedValue(entries);
    const query = `2h atlas ${"x".repeat(500)}`;
    const response = await post({ query, memberId: "member-2" });

    await expect(response.json()).resolves.toEqual({ groups: [], entries });
    expect(findQuickEntryRows).toHaveBeenCalledWith(expect.objectContaining({ query, viewer }));
    expect(searchData).toHaveBeenCalledWith(
      expect.objectContaining({ query: query.slice(0, 120) }),
    );
  });

  it("looks records up as the session's member", async () => {
    findRecords.mockResolvedValue([]);
    const records = [{ type: "person", id: "member-2" }];
    const response = await post({ records, memberId: "member-2" });

    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ records: [] });
    expect(findRecords).toHaveBeenCalledWith(expect.objectContaining({ records, viewer }));
    expect(searchData).not.toHaveBeenCalled();
  });

  it("looks inside a record as the session's member", async () => {
    lookInside.mockResolvedValue({ links: [], groups: [] });
    const inside = { type: "person", id: "0d4f3c57-3c1e-4e0b-9d43-1c6d5c1f0a11" };
    const response = await post({ inside, viewer: { isAdmin: true } });

    await expect(response.json()).resolves.toEqual({ links: [], groups: [] });
    expect(lookInside).toHaveBeenCalledWith(expect.objectContaining({ record: inside, viewer }));
  });

  it.each([
    { records: [] },
    { records: Array.from({ length: 11 }, () => ({ type: "person", id: "1" })) },
    // Its id would be somebody's words.
    { records: [{ type: "time-entry", id: "1" }] },
    { records: [{ type: "password", id: "1" }] },
    { inside: { type: "payslip", id: "0d4f3c57-3c1e-4e0b-9d43-1c6d5c1f0a11" } },
    { inside: { type: "person", id: "not-an-id" } },
  ])("refuses to look up %j", async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(findRecords).not.toHaveBeenCalled();
    expect(lookInside).not.toHaveBeenCalled();
  });

  it.each(["not json", {}, { query: " " }, { query: 5 }, { query: "x".repeat(1201) }])(
    "refuses %j",
    async (body) => {
      expect((await post(body)).status).toBe(400);
      expect(searchData).not.toHaveBeenCalled();
    },
  );

  it("limits each member", async () => {
    check.mockReturnValue({ allowed: false, retryAfterSeconds: 12 });
    const response = await post({ query: "lena" });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("12");
    expect(check).toHaveBeenCalledWith("member-1");
    expect(searchData).not.toHaveBeenCalled();
  });

  it.each([
    [new AuthenticationError(), 401],
    [new AuthorizationError("inactive"), 403],
  ])("maps %s to its status", async (error, status) => {
    requireActiveAppMemberForAction.mockRejectedValue(error);
    expect((await post({ query: "lena" })).status).toBe(status);
  });

  it("answers 500 without the query in the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    searchData.mockRejectedValue(new Error("db down"));

    expect((await post({ query: "lena" })).status).toBe(500);
    expect(JSON.stringify(log.mock.calls)).not.toContain("lena");
    log.mockRestore();
  });
});
