import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import { SickNoteError } from "@/src/server/leave";

const requireAdminAppMember = vi.fn();
const requireAdminAppMemberForAction = vi.fn();
const buildSickNoteZip = vi.fn();

vi.mock("@/src/server/auth/app-access", () => ({
  requireAdminAppMember: (callbackURL: string) => requireAdminAppMember(callbackURL),
  requireAdminAppMemberForAction: () => requireAdminAppMemberForAction(),
}));

// Only the zip builder is replaced; month parsing and `SickNoteError` are the real ones.
vi.mock("@/src/server/leave", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/leave")>()),
  buildSickNoteZip: (input: unknown) => buildSickNoteZip(input),
}));

const { GET } = await import("./route");

function request(search: string, headers: Record<string, string> = {}) {
  return new Request(`http://localhost/api/admin/sick-notes${search}`, { headers });
}

describe("GET /api/admin/sick-notes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireAdminAppMember.mockResolvedValue({ member: { id: "admin-1" } });
    requireAdminAppMemberForAction.mockResolvedValue({ member: { id: "admin-1" } });
    buildSickNoteZip.mockResolvedValue({
      filename: "orvosi-igazolasok-2026-12.zip",
      content: Buffer.from("PK zip"),
    });
  });

  it("streams the month's zip as a private, uncached attachment", async () => {
    const response = await GET(request("?month=2026-12"));

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/zip");
    expect(response.headers.get("Content-Disposition")).toBe(
      'attachment; filename="orvosi-igazolasok-2026-12.zip"',
    );
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("PK zip");
  });

  it("hands the admin and request metadata to the audited builder", async () => {
    await GET(
      request("?month=2026-11", { "x-forwarded-for": "203.0.113.7", "user-agent": "test-agent" }),
    );

    expect(buildSickNoteZip).toHaveBeenCalledWith({
      year: 2026,
      month: 11,
      actorMemberId: "admin-1",
      requestMetadata: { ipAddress: "203.0.113.7", userAgent: "test-agent" },
    });
  });

  it("uses the redirecting guard for a link click", async () => {
    await GET(request("?month=2026-12", { "Sec-Fetch-Dest": "document" }));

    expect(requireAdminAppMember).toHaveBeenCalledWith("/dashboard");
    expect(requireAdminAppMemberForAction).not.toHaveBeenCalled();
  });

  it.each([
    ["no session", new AuthenticationError(), 401],
    ["a non-admin", new AuthorizationError(), 403],
  ])("refuses %s before reading anything", async (_name, error, status) => {
    requireAdminAppMemberForAction.mockRejectedValue(error);

    const response = await GET(request("?month=2026-12"));

    expect(response.status).toBe(status);
    expect(buildSickNoteZip).not.toHaveBeenCalled();
  });

  it.each(["", "?month=2026-13", "?month=26-12", "?month=2026-1"])(
    "rejects the month in %j",
    async (search) => {
      const response = await GET(request(search));

      expect(response.status).toBe(400);
      expect(buildSickNoteZip).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["EMPTY", 404],
    ["TOO_LARGE", 413],
  ] as const)("maps %s to %i", async (code, status) => {
    buildSickNoteZip.mockRejectedValue(new SickNoteError(code));

    const response = await GET(request("?month=2026-12"));

    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
