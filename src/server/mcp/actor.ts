import type { AuthInfo } from "@modelcontextprotocol/server";

import { isSecuritySetupOptionalInDev } from "@/src/server/auth/security-setup-mode";
import { prisma } from "@/src/server/db/client";
import type { TimeTrackingRequestMetadata } from "@/src/server/time-tracking";

import { isMcpAdminScope, parseGrantedScopes, type McpScope } from "./scopes";

/**
 * Who an MCP call acts for.
 *
 * There is no session here. A bearer token is not a session — it survives a deactivation until it
 * expires — so the `ACTIVE` / `deletedAt` re-check in `resolveMcpActor` runs on EVERY call. That is
 * the only place a deactivation takes effect between token refreshes, which is why it is a database
 * read per request rather than something cached.
 */
export type McpActor = {
  member: McpActorMember;
  /** The access token's `sub`, i.e. the Better Auth user id. */
  authUserId: string;
  /** What works right now: the admin scopes drop out the moment {@link isAdmin} turns false. */
  scopes: ReadonlySet<McpScope>;
  /** ADMIN role plus an authenticator app, read on this call — what the web's admin actions need. */
  isAdmin: boolean;
  /** CIMD URL or registered client id. Recorded on every write. */
  clientId: string;
  /** The token's `jti` — the rate-limit key and the audit correlation handle. */
  tokenId: string;
  requestMetadata: TimeTrackingRequestMetadata;
  /** Raw token, needed only to hand the SDK a well-formed `AuthInfo`. */
  token: string;
  expiresAt?: number;
};

/**
 * The member fields the toolsets read. A narrow hand-written shape rather than the Prisma model, so
 * the `select` below and the type cannot drift, and so a fake actor in a unit test is three lines.
 */
export type McpActorMember = {
  id: string;
  displayName: string;
  role: "ADMIN" | "MEMBER";
  currentProfile: "CONTRACTOR" | "EMPLOYEE";
  timezone: string;
  locale: string;
  durationDisplayFormat: "DECIMAL_HOURS" | "HOURS_MINUTES";
  defaultTrackingMode: "TRACKED" | "DECLARED";
};

const actorMemberSelect = {
  id: true,
  displayName: true,
  role: true,
  currentProfile: true,
  timezone: true,
  locale: true,
  durationDisplayFormat: true,
  defaultTrackingMode: true,
  status: true,
  deletedAt: true,
  authUser: { select: { twoFactorEnabled: true } },
} as const;

/**
 * Thrown when a structurally valid token no longer maps to a member who may act.
 *
 * The route turns this into a 401 `invalid_token` rather than a tool error, so the client drops the
 * token and re-runs the OAuth flow — where it fails at login, which is the correct end state for a
 * deactivated member. A 200 with `isError` would leave the client retrying forever.
 */
export class McpInvalidTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpInvalidTokenError";
  }
}

type AccessTokenClaims = {
  sub?: unknown;
  scope?: unknown;
  client_id?: unknown;
  azp?: unknown;
  jti?: unknown;
  exp?: unknown;
  iat?: unknown;
};

type ActorDb = {
  member: { findUnique: (args: unknown) => Promise<unknown> };
  oauthConsent: { findFirst: (args: unknown) => Promise<unknown> };
};

export async function resolveMcpActor(
  claims: AccessTokenClaims,
  request: Request,
  deps: { db?: ActorDb } = {},
): Promise<McpActor> {
  const authUserId = typeof claims.sub === "string" ? claims.sub : null;

  if (!authUserId) {
    throw new McpInvalidTokenError("Access token carries no subject.");
  }

  const db = deps.db ?? (prisma as unknown as ActorDb);

  const member = (await db.member.findUnique({
    where: { authUserId },
    select: actorMemberSelect,
  })) as
    | (McpActorMember & {
        status: string;
        deletedAt: Date | null;
        authUser?: { twoFactorEnabled: boolean | null } | null;
      })
    | null;

  // Mirrors `getCurrentMember` + the ACTIVE gate, not `requireActiveAppMember`: the security-setup
  // and second-factor gates belong to the *browser* session, and they are enforced where the grant
  // is made — by the before-hook in `auth.ts` on `/oauth2/authorize` and `/oauth2/consent`
  // (`strong-auth-gate.ts`). The `/consent` page alone was not enough: authorize skips it for a
  // client the member already approved. Re-checking them here would fail every call for a member
  // who legitimately consented, since a token carries no 2FA cookie.
  if (!member || member.deletedAt || member.status !== "ACTIVE") {
    throw new McpInvalidTokenError("The member this token was issued for is no longer active.");
  }

  const clientId =
    (typeof claims.client_id === "string" && claims.client_id) ||
    (typeof claims.azp === "string" && claims.azp) ||
    null;

  if (!clientId) {
    throw new McpInvalidTokenError("Access token names no client.");
  }

  await assertGrantStillLive(db, { authUserId, clientId, issuedAt: claims.iat });

  const isAdmin = canUseAdminScopes({
    role: member.role,
    twoFactorEnabled: member.authUser?.twoFactorEnabled,
  });
  const granted = parseGrantedScopes(claims.scope);

  return {
    member: {
      id: member.id,
      displayName: member.displayName,
      role: member.role,
      currentProfile: member.currentProfile,
      timezone: member.timezone,
      locale: member.locale,
      durationDisplayFormat: member.durationDisplayFormat,
      defaultTrackingMode: member.defaultTrackingMode,
    },
    authUserId,
    scopes: isAdmin ? granted : new Set([...granted].filter((scope) => !isMcpAdminScope(scope))),
    isAdmin,
    clientId,
    tokenId: typeof claims.jti === "string" ? claims.jti : "unknown",
    requestMetadata: {
      ipAddress: request.headers.get("x-forwarded-for"),
      // The client identity, not a browser UA: `user-agent` on an MCP call is Anthropic's fetcher,
      // which says nothing about who acted. The client id does.
      userAgent: request.headers.get("user-agent"),
      channel: "MCP",
      clientId,
    },
    token: readBearerToken(request) ?? "",
    ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
  };
}

/**
 * The same bar `requireAdminAppMemberForAction` sets on the web and the REST API sets on its admin
 * scopes. Read on every call, so a demotion or a switched-off authenticator ends an agent's admin
 * access on its next request instead of when the token expires.
 */
export function canUseAdminScopes(member: {
  role: "ADMIN" | "MEMBER";
  twoFactorEnabled: boolean | null | undefined;
}) {
  return (
    member.role === "ADMIN" && (isSecuritySetupOptionalInDev() || Boolean(member.twoFactorEnabled))
  );
}

/**
 * The member has not taken this app's access away since the token was issued.
 *
 * Access tokens bound to `/api/mcp` are JWTs, and the provider never stores a JWT access token: it is
 * checked against the JWKS alone. So "Disconnect" in Connected apps — which deletes the consent and
 * the stored tokens — could not reach a token already in the app's hands, and that token kept working
 * until it expired, up to an hour. The consent row is the one thing Disconnect removes that every
 * live grant has (no client here may skip consent), so a token is honoured only while a consent for
 * its client exists and that consent is no younger than the token. The second half matters on
 * reconnect: a new consent must not bring the tokens minted under the old one back to life.
 *
 * `iat` is whole seconds and the consent's timestamp is not, so the consent is truncated the same way
 * before comparing — a token issued in the same second as its consent is not refused.
 */
async function assertGrantStillLive(
  db: ActorDb,
  input: { authUserId: string; clientId: string; issuedAt: unknown },
) {
  if (typeof input.issuedAt !== "number" || !Number.isFinite(input.issuedAt)) {
    throw new McpInvalidTokenError("Access token carries no issue time.");
  }

  const consent = (await db.oauthConsent.findFirst({
    where: { userId: input.authUserId, clientId: input.clientId },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  })) as { createdAt: Date } | null;

  if (!consent) {
    throw new McpInvalidTokenError("Access to this app has been disconnected.");
  }

  if (Math.floor(consent.createdAt.getTime() / 1000) > input.issuedAt) {
    throw new McpInvalidTokenError("This token was issued before the app was connected again.");
  }
}

function readBearerToken(request: Request) {
  const header = request.headers.get("authorization");
  if (!header) return null;

  const [scheme, ...rest] = header.split(" ");
  if (!scheme || !/^(bearer|dpop)$/i.test(scheme)) return null;

  return rest.join(" ").trim() || null;
}

/**
 * The SDK's `AuthInfo`. `token`, `clientId` and `scopes` are required there even though our tools
 * read the actor from the closure instead — the SDK surfaces this on `ctx.http.authInfo`, and a
 * malformed one would make that unreadable for anything added later.
 */
export function toAuthInfo(actor: McpActor): AuthInfo {
  return {
    token: actor.token,
    clientId: actor.clientId,
    scopes: [...actor.scopes],
    ...(actor.expiresAt === undefined ? {} : { expiresAt: actor.expiresAt }),
    extra: {
      memberId: actor.member.id,
      tokenId: actor.tokenId,
    },
  };
}
