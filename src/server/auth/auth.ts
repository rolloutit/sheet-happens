import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { passkey } from "@better-auth/passkey";
import { prismaAdapter } from "@better-auth/prisma-adapter";
import { APIError, betterAuth } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { jwt, magicLink, twoFactor } from "better-auth/plugins";
import type { GoogleProfile } from "better-auth/social-providers";

import {
  canCreateAuthUser,
  canCreateInvitationSession,
  canSendAuthLink,
} from "@/src/server/auth/invite-policy";
import { canCreateMemberSession } from "@/src/server/auth/member-session-policy";
import { sendMagicLinkEmail, sendPasswordResetEmail } from "@/src/server/auth/auth-emails";
import {
  decodeJwtPayload,
  getGoogleAuthSettings,
  isAllowedGoogleWorkspaceProfile,
} from "@/src/server/auth/sign-in-methods";
import { createPasskeySecondFactorSessionMarker } from "@/src/server/auth/passkey-second-factor";
import {
  evaluateStrongAuthGate,
  isStrongAuthGatedPath,
  OAUTH_AUTHORIZE_ENDPOINT_PATH,
  strongAuthRedirectPath,
} from "@/src/server/auth/strong-auth-gate";
import { authSecret } from "@/src/server/auth/auth-secret";
import { authHost, authHostname, authOrigin, authUrls } from "@/src/server/auth/auth-urls";
import { prisma } from "@/src/server/db/client";
import { isDynamicClientRegistrationEnabled } from "@/src/server/mcp/config";
import { MCP_SCOPES } from "@/src/server/mcp/scopes";

const appName = "Sheet Happens";
const localDevelopmentOrigins = ["http://localhost:3000", "http://127.0.0.1:3000"];
const authBaseURLConfig =
  process.env.NODE_ENV === "production"
    ? authOrigin
    : {
        allowedHosts: Array.from(new Set([authHost, "localhost:3000", "127.0.0.1:3000"])),
        fallback: authOrigin,
      };
const passkeyOrigins =
  process.env.NODE_ENV === "production"
    ? authOrigin
    : Array.from(new Set([authOrigin, ...localDevelopmentOrigins]));
const passkeyRpID = process.env.NODE_ENV === "production" ? authHostname : undefined;
export const googleAuthSettings = getGoogleAuthSettings();

const trustedOrigins = [
  authOrigin,
  ...(process.env.NODE_ENV === "production" ? [] : localDevelopmentOrigins),
  ...(process.env.AUTH_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
];

type PasskeyAuditRecord = {
  id?: unknown;
  userId?: unknown;
  name?: unknown;
  deviceType?: unknown;
  backedUp?: unknown;
  transports?: unknown;
};

type AuthSessionRecord = {
  userId?: unknown;
  token?: unknown;
  expiresAt?: unknown;
};

type AuthHookContext = {
  path?: string;
} | null;

const authRateLimitWindowSeconds = 15 * 60;

export const auth = betterAuth({
  appName,
  baseURL: authBaseURLConfig,
  secret: authSecret,
  trustedOrigins,
  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),
  /**
   * The OAuth provider's client-management endpoints, which `mcp()` mounts and which accept any
   * session: a member could register a client named "claude.ai" with their own redirect URI and send
   * a colleague an authorization link the consent screen would present under that name. In
   * production CIMD is the only way a client exists here (docs/mcp-server.md §11), and dev DCR goes
   * through `/oauth2/register`, which is not on this list. `disabledPaths` only closes the HTTP
   * routes; nothing in the app calls these server-side either.
   */
  disabledPaths: [
    "/oauth2/create-client",
    "/oauth2/update-client",
    "/oauth2/delete-client",
    "/oauth2/client/rotate-secret",
    "/oauth2/client/rotate-keys",
  ],
  rateLimit: {
    enabled: true,
    storage: "database",
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: authRateLimitWindowSeconds, max: 20 },
      "/sign-in/magic-link": { window: authRateLimitWindowSeconds, max: 5 },
      "/request-password-reset": { window: authRateLimitWindowSeconds, max: 5 },
      "/sign-in/social": { window: authRateLimitWindowSeconds, max: 10 },
      "/passkey/generate-authenticate-options": { window: authRateLimitWindowSeconds, max: 10 },
      "/passkey/verify-authentication": { window: authRateLimitWindowSeconds, max: 10 },
      "/two-factor/*": { window: authRateLimitWindowSeconds, max: 10 },
    },
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user) => {
          if (await canCreateAuthUser(user.email)) {
            return;
          }

          return false;
        },
      },
    },
    session: {
      create: {
        before: async (session: AuthSessionRecord) => {
          if (typeof session.userId !== "string") {
            return false;
          }

          const member = await prisma.member.findUnique({
            where: {
              authUserId: session.userId,
            },
            select: {
              deletedAt: true,
              status: true,
            },
          });

          if (canCreateMemberSession(member)) {
            return true;
          }

          return canCreateInvitationSession(session.userId);
        },
        after: async (session: AuthSessionRecord, context: AuthHookContext) => {
          await markPasskeySessionAsSecondFactor(session, context);
          // Only tells the inactive member list who is still around; it must not fail a sign-in.
          if (typeof session.userId === "string") {
            await prisma.member
              .updateMany({
                where: { authUserId: session.userId },
                data: { lastSignInAt: new Date() },
              })
              .catch((error: unknown) => {
                console.error("[auth] Failed to record the sign-in time.", error);
              });
          }
        },
      },
    },
  },
  /**
   * Passkey rows are created with the raw adapter, so `databaseHooks` never sees them — Better Auth
   * 1.7 also narrowed that option to user/session/account/verification. This endpoint hook is the
   * only place the created row's `id` is still reachable, which is what the audit entry records.
   */
  hooks: {
    /**
     * Factor management and OAuth grants need a session that has passed the second factor — see
     * `strong-auth-gate.ts` for why Better Auth's own session check is not enough here.
     */
    before: createAuthMiddleware(async (ctx) => {
      if (!isStrongAuthGatedPath(ctx.path)) {
        return;
      }

      const session = await getSessionFromCtx(ctx);

      // No session: the endpoint refuses on its own (or, for authorize, sends the browser to
      // `/login` with the request attached), and the gate runs again once there is one.
      if (!session) {
        return;
      }

      const result = await evaluateStrongAuthGate({
        path: ctx.path,
        userId: session.user.id,
        sessionToken: session.session.token,
        cookieHeader: ctx.headers?.get("cookie"),
      });

      if (result === "allowed") {
        return;
      }

      if (ctx.path === OAUTH_AUTHORIZE_ENDPOINT_PATH && ctx.request) {
        const url = new URL(ctx.request.url);

        throw ctx.redirect(strongAuthRedirectPath(result, `${url.pathname}${url.search}`));
      }

      throw new APIError("FORBIDDEN", {
        code:
          result === "second_factor_required"
            ? "SECOND_FACTOR_REQUIRED"
            : "SECURITY_SETUP_REQUIRED",
        message:
          result === "second_factor_required"
            ? "Verify your second factor before changing sign-in methods or connecting apps."
            : "Complete security setup before connecting apps.",
      });
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/passkey/verify-registration") {
        return;
      }

      await auditPasskeyAdded(ctx.context.returned as PasskeyAuditRecord);
    }),
  },
  ...(googleAuthSettings.enabled
    ? {
        account: {
          accountLinking: {
            trustedProviders: ["google"],
            allowDifferentEmails: false,
            updateUserInfoOnLink: false,
          },
          encryptOAuthTokens: true,
        },
        socialProviders: {
          google: {
            clientId: googleAuthSettings.clientId,
            clientSecret: googleAuthSettings.clientSecret,
            disableSignUp: true,
            hd: googleAuthSettings.hostedDomain,
            prompt: "select_account",
            getUserInfo: async (tokens) => {
              const profile = tokens.idToken ? decodeJwtPayload(tokens.idToken) : null;

              if (
                !profile ||
                !isAllowedGoogleWorkspaceProfile(profile, googleAuthSettings.allowedDomains)
              ) {
                return null;
              }

              const user = mapGoogleProfile(profile);

              if (!user) {
                return null;
              }

              return {
                user,
                /**
                 * 1.7 types `data` as the declared raw profile because the account-key resolver
                 * reads `sub` off it after this hook returns. `decodeJwtPayload` can only promise
                 * `Record<string, unknown>`; `mapGoogleProfile` has already asserted `sub`.
                 */
                data: profile as unknown as GoogleProfile,
              };
            },
          },
        },
      }
    : {}),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    requireEmailVerification: true,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    resetPasswordTokenExpiresIn: 30 * 60,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      if (!(await canSendAuthLink(user.email))) {
        return;
      }

      await sendPasswordResetEmail({ email: user.email, url });
    },
    onPasswordReset: async ({ user }, request) => {
      await auditPasswordReset(user.id, request);
    },
  },
  plugins: [
    magicLink({
      expiresIn: 10 * 60,
      storeToken: "hashed",
      sendMagicLink: async ({ email, url }) => {
        if (!(await canSendAuthLink(email))) {
          return;
        }

        await sendMagicLinkEmail({ email, url });
      },
    }),
    passkey({
      ...(passkeyRpID ? { rpID: passkeyRpID } : {}),
      rpName: appName,
      origin: passkeyOrigins,
      authentication: {
        afterVerification: ({ verification }) => {
          if (verification.authenticationInfo.userVerified) {
            return;
          }

          throw new APIError("UNAUTHORIZED", {
            code: "PASSKEY_USER_VERIFICATION_REQUIRED",
            message: "Passkey user verification is required.",
          });
        },
      },
    }),
    twoFactor({
      allowPasswordless: true,
      issuer: appName,
    }),
    /**
     * The OAuth provider signs access tokens with these keys, so `jwt()` has to be registered
     * alongside `mcp()` — the provider throws `jwt_config` at context creation without it.
     *
     * `issuer` is pinned rather than left to default to `ctx.baseURL`: that is empty outside
     * production (the dynamic `baseURL` config above), which would leave discovery advertising an
     * empty issuer and every `iss` claim unverifiable in dev and e2e.
     */
    jwt({
      disableSettingJwtHeader: true,
      jwt: {
        issuer: authUrls.issuer,
      },
    }),
    /**
     * `mcp()` *is* `@better-auth/oauth-provider` with the RFC 9728 protected-resource document
     * bolted on, so `oauthProvider()` must never be registered next to it. It force-appends
     * `resource` to both `resources` and `clientRegistrationDefaultResources`, which is what makes
     * issued access tokens JWTs (an audience-less token would be opaque) and what links every
     * newly registered client — CIMD ones included — to this resource.
     */
    mcp({
      loginPage: "/login",
      consentPage: "/consent",
      resource: authUrls.mcpResource,
      scopes: [...MCP_SCOPES],
      allowDynamicClientRegistration: isDynamicClientRegistrationEnabled(),
      // A tool registering itself (the Inspector, the e2e client) has no session and no initial
      // access token, so DCR is useless without this. Both flags move together and are off in
      // production, where CIMD is the only way in.
      allowUnauthenticatedClientRegistration: isDynamicClientRegistrationEnabled(),
    }),
    /**
     * Client ID Metadata Documents. Adds `client_id_metadata_document_supported` and, as a side
     * effect, `"none"` to `token_endpoint_auth_methods_supported` — the pair Claude looks for before
     * it will identify itself with Anthropic's hosted client metadata instead of registering.
     */
    cimd({
      fetchClientMetadataResource,
      metadataProfile: "mcp-2026-07-28",
    }),
    nextCookies(),
  ],
});

/**
 * `betterAuth()` builds its context eagerly at module load and stores it as a bare promise, so
 * every plugin `init` runs the moment this file is imported. Since `mcp()` was added that init
 * touches the database — `@better-auth/oauth-provider` seeds the `oauthResource` row for
 * `authUrls.mcpResource` — and with no database reachable the promise rejects with nobody
 * awaiting it yet. Node reports that as an unhandled rejection, which is enough to fail a whole
 * `vitest run` (the unit job has no Postgres, and any test that transitively imports
 * `auth/session` imports this file).
 *
 * Attaching a handler only stops the *unhandled* report: `handler` and `api` still await
 * `$context` on every request, so a genuinely broken boot surfaces there as it always did. This
 * mirrors what better-auth already does with its own schema check.
 */
void auth.$context.catch((error: unknown) => {
  console.error("[auth] Failed to initialise the Better Auth context.", error);
});

export type Auth = typeof auth;

async function auditPasskeyAdded(passkey: PasskeyAuditRecord) {
  if (typeof passkey.id !== "string" || typeof passkey.userId !== "string") {
    return;
  }

  const member = await prisma.member.findUnique({
    where: {
      authUserId: passkey.userId,
    },
    select: {
      id: true,
    },
  });

  if (!member) return;

  await prisma.auditLog.create({
    data: {
      actorMemberId: member.id,
      action: "security.passkey_added",
      targetType: "passkey",
      targetId: passkey.id,
      after: {
        name: typeof passkey.name === "string" ? passkey.name : null,
        deviceType: typeof passkey.deviceType === "string" ? passkey.deviceType : null,
        backedUp: typeof passkey.backedUp === "boolean" ? passkey.backedUp : null,
        transports: typeof passkey.transports === "string" ? passkey.transports : null,
      },
    },
  });
}

async function markPasskeySessionAsSecondFactor(
  session: AuthSessionRecord,
  context: AuthHookContext,
) {
  if (!context?.path?.includes("/passkey/verify-authentication")) return;

  const expiresAt = getSessionExpiresAt(session.expiresAt);

  if (typeof session.userId !== "string" || typeof session.token !== "string" || !expiresAt) {
    return;
  }

  await createPasskeySecondFactorSessionMarker({
    userId: session.userId,
    sessionToken: session.token,
    expiresAt,
  });
}

function getSessionExpiresAt(expiresAt: unknown) {
  if (expiresAt instanceof Date && Number.isFinite(expiresAt.getTime())) {
    return expiresAt;
  }

  if (typeof expiresAt === "string" || typeof expiresAt === "number") {
    const parsed = new Date(expiresAt);

    if (Number.isFinite(parsed.getTime())) {
      return parsed;
    }
  }

  return null;
}

async function auditPasswordReset(authUserId: string, request?: Request) {
  const member = await prisma.member.findUnique({
    where: {
      authUserId,
    },
    select: {
      id: true,
    },
  });

  if (!member) return;

  await prisma.auditLog.create({
    data: {
      actorMemberId: member.id,
      action: "security.password_reset",
      targetType: "member",
      targetId: member.id,
      after: {
        authUserId,
      },
      ipAddress: request?.headers.get("x-forwarded-for"),
      userAgent: request?.headers.get("user-agent"),
    },
  });
}

function mapGoogleProfile(profile: Record<string, unknown>) {
  const email = readOptionalString(profile.email);
  const subject = readOptionalString(profile.sub);

  // `sub` is no longer returned as `user.id` (1.7 types it `id?: never`) — Better Auth derives
  // `account.accountId` from the provider's own `accountSubject`, which for Google is `profile.sub`.
  // The guard stays so a profile without a subject is still rejected before any account is linked.
  if (!email || !subject) {
    return null;
  }

  return {
    name: readOptionalString(profile.name) ?? email,
    email,
    image: readOptionalString(profile.picture),
    emailVerified: profile.email_verified === true,
  };
}

function readOptionalString(value: unknown) {
  return typeof value === "string" && value ? value : undefined;
}
