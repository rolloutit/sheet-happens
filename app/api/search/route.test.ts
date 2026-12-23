import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";

const requireActiveAppMemberForAction = vi.fn();
const hasAdminAccess = vi.fn();
const searchData = vi.fn();
const check = vi.fn();

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/src/server/auth/app-access", () => ({
  requireActiveAppMemberForAction: () => requireActiveAppMemberForAction(),
  hasAdminAccess: (access: unknown) => hasAdminAccess(access),
}));
vi.mock("@/src/server/search", () => ({
  searchData: (input: unknown) => searchData(input),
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

  it.each(["not json", {}, { query: " " }, { query: 5 }, { query: "x".repeat(121) }])(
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
