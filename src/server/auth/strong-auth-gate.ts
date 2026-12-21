import { hasPasskeySatisfiedSecondFactor } from "./passkey-second-factor";
import {
  isSecondFactorCookieSatisfied,
  readCookie,
  SECOND_FACTOR_COOKIE_NAME,
} from "./second-factor-cookie";
import { isSecuritySetupOptionalInDev } from "./security-setup-mode";
import { prisma } from "@/src/server/db/client";

/**
 * The second factor, enforced on Better Auth's own endpoints.
 *
 * Better Auth's `twoFactor` plugin only interrupts `/sign-in/email`, `/sign-in/username` and
 * `/sign-in/phone-number`. A magic link or a Google sign-in therefore ends in a complete Better Auth
 * session even for a member with an authenticator app, and the second factor is enforced by this app
 * alone (`getAppAccessState` → `second_factor_required`). Pages and Server Actions go through that
 * check; Better Auth's endpoints under `/api/auth/*` do not — they only ask for *a* session.
 *
 * Left like that, a session that has passed only the first factor could change the factors
 * themselves: register a passkey of its own (which then satisfies the second factor on its next
 * sign-in), generate fresh backup codes, or switch the authenticator app off. It could also finish an
 * OAuth authorization and walk away with an MCP access token. This gate refuses exactly those
 * endpoints until the session has passed the second factor, by the same rule the app uses.
 */

/** Endpoints that change sign-in factors or account credentials. Refused with 403. */
const FACTOR_MANAGEMENT_PATHS = new Set([
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
  "/passkey/delete-passkey",
  "/passkey/update-passkey",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/get-totp-uri",
  "/two-factor/generate-backup-codes",
  "/change-password",
  "/change-email",
  "/delete-user",
]);

/**
 * Endpoints that grant an OAuth client access to the member's data.
 *
 * `/oauth2/authorize` belongs here because it skips the consent page entirely when the member has
 * already consented to that client, so the app's own gate on `/consent` never runs. These also need a
 * completed security setup, which the consent page used to be the only thing enforcing.
 */
const OAUTH_GRANT_PATHS = new Set([
  "/oauth2/authorize",
  "/oauth2/consent",
  "/oauth2/continue",
  "/oauth2/update-consent",
]);

export const OAUTH_AUTHORIZE_ENDPOINT_PATH = "/oauth2/authorize";

export type StrongAuthGateResult = "allowed" | "second_factor_required" | "security_setup_required";

type GateDb = {
  user: { findUnique: (args: unknown) => Promise<unknown> };
  passkey: { count: (args: unknown) => Promise<number> };
};

export function isStrongAuthGatedPath(path: string | undefined) {
  return Boolean(path && (FACTOR_MANAGEMENT_PATHS.has(path) || OAUTH_GRANT_PATHS.has(path)));
}

export async function evaluateStrongAuthGate(
  input: {
    path: string;
    userId: string;
    sessionToken: string;
    cookieHeader: string | null | undefined;
  },
  deps: {
    db?: GateDb;
    hasPasskeySecondFactor?: typeof hasPasskeySatisfiedSecondFactor;
    securitySetupOptional?: boolean;
  } = {},
): Promise<StrongAuthGateResult> {
  if (!isStrongAuthGatedPath(input.path)) {
    return "allowed";
  }

  const db = deps.db ?? (prisma as unknown as GateDb);
  const isOAuthGrant = OAUTH_GRANT_PATHS.has(input.path);

  const [user, passkeyCount] = await Promise.all([
    db.user.findUnique({
      where: { id: input.userId },
      select: { twoFactorEnabled: true },
    }) as Promise<{ twoFactorEnabled: boolean | null } | null>,
    isOAuthGrant ? db.passkey.count({ where: { userId: input.userId } }) : Promise.resolve(0),
  ]);

  const twoFactorEnabled = user?.twoFactorEnabled === true;

  if (twoFactorEnabled) {
    const sessionInput = { userId: input.userId, sessionToken: input.sessionToken };
    const cookieValue = readCookie(input.cookieHeader, SECOND_FACTOR_COOKIE_NAME);
    const satisfied =
      isSecondFactorCookieSatisfied(cookieValue, sessionInput) ||
      (await (deps.hasPasskeySecondFactor ?? hasPasskeySatisfiedSecondFactor)(sessionInput));

    if (!satisfied) {
      return "second_factor_required";
    }
  }

  const securitySetupOptional = deps.securitySetupOptional ?? isSecuritySetupOptionalInDev();

  if (isOAuthGrant && !securitySetupOptional && !twoFactorEnabled && passkeyCount === 0) {
    return "security_setup_required";
  }

  return "allowed";
}

/**
 * Where a browser is sent when `/oauth2/authorize` is refused, carrying the authorization along so it
 * resumes once the member is through. Mirrors `secondFactorRoute` / `securitySetupRoute` in
 * `app-access.ts`, which cannot be imported here: that module reaches `auth.ts` through `session.ts`.
 */
export function strongAuthRedirectPath(
  result: Exclude<StrongAuthGateResult, "allowed">,
  resumeURL: string,
) {
  if (result === "second_factor_required") {
    return `/two-factor?callbackURL=${encodeURIComponent(resumeURL)}`;
  }

  return `/settings?${new URLSearchParams({ setup: "required", callbackURL: resumeURL }).toString()}`;
}
