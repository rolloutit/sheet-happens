/**
 * MCP OAuth scopes. Kept free of imports so `auth.ts`, the route handler and the unit tests can all
 * read it without dragging Prisma or Better Auth in.
 */

/**
 * Everything the authorization server may grant. `openid`/`profile`/`offline_access` are Better
 * Auth's own; the `time:*` and `admin:*` pairs are what the toolsets gate on.
 *
 * The order matters twice: it is the order the consent page lists them in, and the protected
 * resource metadata's `scopes_supported` is derived from it (with the OIDC ones filtered out by
 * `@better-auth/mcp`).
 */
export const MCP_SCOPES = [
  "openid",
  "profile",
  "offline_access",
  "time:read",
  "time:write",
  "admin:read",
  "admin:write",
] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

/** The scopes a toolset can require. The OIDC ones are never checked by a tool. */
export const MCP_TOOL_SCOPES = ["time:read", "time:write", "admin:read", "admin:write"] as const;

export type McpToolScope = (typeof MCP_TOOL_SCOPES)[number];

/**
 * The scopes that reach other members. They work only while the member is an admin with an
 * authenticator app, whatever the token says: `resolveMcpActor` drops them otherwise, and the
 * consent page never grants them to anyone else.
 */
export const MCP_ADMIN_SCOPES = ["admin:read", "admin:write"] as const;

export function isMcpAdminScope(value: string) {
  return (MCP_ADMIN_SCOPES as readonly string[]).includes(value);
}

/**
 * Advertised in the 401 challenge so a client asks for the tool scopes instead of everything in
 * `scopes_supported`. The challenge is answered before anyone has signed in, so it cannot know the
 * role: every client asks for the admin pair, and the consent step leaves it out for a non-admin.
 */
export const MCP_CHALLENGE_SCOPES = MCP_TOOL_SCOPES;

/**
 * Reserved for later toolsets (`docs/mcp-server.md` §15). Listed here so a future scope name cannot
 * be introduced twice, and so `MCP_SCOPES` stays the single grantable set.
 */
export const MCP_RESERVED_SCOPES = ["reports:read", "timesheets:read"] as const;

export function isMcpToolScope(value: string): value is McpToolScope {
  return (MCP_TOOL_SCOPES as readonly string[]).includes(value);
}

/**
 * Parses an OAuth `scope` claim. RFC 6749 says space-delimited; tolerate arbitrary whitespace and
 * ignore anything outside the granted set so an unknown scope can never widen access.
 */
export function parseGrantedScopes(scopeClaim: unknown): ReadonlySet<McpScope> {
  if (typeof scopeClaim !== "string") {
    return new Set();
  }

  const granted = new Set<McpScope>();

  for (const candidate of scopeClaim.split(/\s+/)) {
    if ((MCP_SCOPES as readonly string[]).includes(candidate)) {
      granted.add(candidate as McpScope);
    }
  }

  return granted;
}
