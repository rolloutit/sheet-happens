import { describe, expect, it, vi } from "vitest";

import { resolveMcpActor } from "./actor";
import { grantableScopes, groupConsentScopes } from "./consent";
import { requiredScopeForRequest } from "./registry";
import { MCP_SCOPES } from "./scopes";

vi.mock("@/src/server/db/client", () => ({ prisma: {} }));
vi.mock("@/src/server/auth/security-setup-mode", () => ({
  isSecuritySetupOptionalInDev: () => false,
}));

function actorFor(role: "ADMIN" | "MEMBER", twoFactorEnabled: boolean) {
  return resolveMcpActor(
    { sub: "user-1", client_id: "client", iat: 2_000_000_000, scope: MCP_SCOPES.join(" ") },
    new Request("http://localhost:3000/api/mcp"),
    {
      db: {
        member: {
          findUnique: async () => ({
            id: "member-1",
            role,
            status: "ACTIVE",
            deletedAt: null,
            authUser: { twoFactorEnabled },
          }),
        },
        oauthConsent: { findFirst: async () => ({ createdAt: new Date(0) }) },
      },
    },
  );
}

describe("admin access over MCP", () => {
  it("keeps the admin scopes of an admin with an authenticator app", async () => {
    const actor = await actorFor("ADMIN", true);

    expect(actor.isAdmin).toBe(true);
    expect(actor.scopes.has("admin:write")).toBe(true);
  });

  it.each([
    ["a member", "MEMBER", true],
    ["an admin without an authenticator app", "ADMIN", false],
  ] as const)("drops them for %s, and keeps the rest", async (_who, role, twoFactor) => {
    const actor = await actorFor(role, twoFactor);

    expect(actor.isAdmin).toBe(false);
    expect([...actor.scopes].filter((scope) => scope.startsWith("admin:"))).toEqual([]);
    expect(actor.scopes.has("time:write")).toBe(true);
  });

  it("offers them on the consent page to an admin only", () => {
    const groupsFor = (isAdmin: boolean) =>
      groupConsentScopes(grantableScopes(MCP_SCOPES, isAdmin)).map((group) => group.id);

    expect(groupsFor(true)).toEqual([
      "timeRead",
      "timeWrite",
      "adminRead",
      "adminWrite",
      "identity",
    ]);
    expect(groupsFor(false)).toEqual(["timeRead", "timeWrite", "identity"]);
  });

  /** Or an admin write could ride along behind a read in one legacy batch. */
  it("demands the strictest scope of a legacy batch", () => {
    const toolCall = (name: string) => ({ method: "tools/call", params: { name } });
    const scopeOf = (...names: string[]) =>
      requiredScopeForRequest(new Request("http://localhost/api/mcp"), names.map(toolCall));

    expect(scopeOf("time_create_entry", "admin_approve_timesheet", "admin_report")).toBe(
      "admin:write",
    );
    expect(scopeOf("unknown_tool", "time_summary", "time_create_entry")).toBe("time:write");
  });
});
