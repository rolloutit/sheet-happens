import { describe, expect, it, vi } from "vitest";

import {
  hashSessionToken,
  readCookie,
  SECOND_FACTOR_COOKIE_NAME,
  signSecondFactorPayload,
} from "./second-factor-cookie";
import {
  evaluateStrongAuthGate,
  isStrongAuthGatedPath,
  strongAuthRedirectPath,
} from "./strong-auth-gate";

vi.mock("@/src/server/db/client", () => ({ prisma: {} }));

const USER_ID = "auth-user-1";
const SESSION_TOKEN = "session-token-1";

function fakeDb(input: { twoFactorEnabled: boolean; passkeys?: number }) {
  return {
    user: { findUnique: vi.fn().mockResolvedValue({ twoFactorEnabled: input.twoFactorEnabled }) },
    passkey: { count: vi.fn().mockResolvedValue(input.passkeys ?? 0) },
  };
}

function cookieHeader(value: string) {
  return `other=1; ${SECOND_FACTOR_COOKIE_NAME}=${value}; trailing=2`;
}

function sessionBoundCookie(
  overrides: { userId?: string; sessionToken?: string; expiresAt?: number } = {},
) {
  return signSecondFactorPayload({
    userId: overrides.userId ?? USER_ID,
    tokenHash: hashSessionToken(overrides.sessionToken ?? SESSION_TOKEN),
    expiresAt: overrides.expiresAt ?? Date.now() + 60_000,
  });
}

function evaluate(
  path: string,
  options: {
    twoFactorEnabled?: boolean;
    passkeys?: number;
    cookie?: string | null;
    passkeyMarker?: boolean;
    securitySetupOptional?: boolean;
  } = {},
) {
  return evaluateStrongAuthGate(
    {
      path,
      userId: USER_ID,
      sessionToken: SESSION_TOKEN,
      cookieHeader: options.cookie === undefined ? null : options.cookie,
    },
    {
      db: fakeDb({
        twoFactorEnabled: options.twoFactorEnabled ?? true,
        passkeys: options.passkeys,
      }),
      hasPasskeySecondFactor: vi.fn().mockResolvedValue(options.passkeyMarker ?? false),
      securitySetupOptional: options.securitySetupOptional ?? false,
    },
  );
}

describe("isStrongAuthGatedPath", () => {
  /**
   * The endpoints that let a first-factor session take an account over: register its own passkey,
   * mint backup codes, switch TOTP off, or grant an OAuth client access.
   */
  it.each([
    "/passkey/generate-register-options",
    "/passkey/verify-registration",
    "/two-factor/enable",
    "/two-factor/disable",
    "/two-factor/generate-backup-codes",
    "/oauth2/authorize",
    "/oauth2/consent",
    "/oauth2/continue",
  ])("gates %s", (path) => {
    expect(isStrongAuthGatedPath(path)).toBe(true);
  });

  /** The ways the second factor gets satisfied must stay open, or nobody could pass it. */
  it.each([
    "/two-factor/verify-totp",
    "/two-factor/verify-backup-code",
    "/passkey/generate-authenticate-options",
    "/passkey/verify-authentication",
    "/magic-link/verify",
    "/get-session",
    "/sign-out",
    undefined,
  ])("leaves %s open", (path) => {
    expect(isStrongAuthGatedPath(path)).toBe(false);
  });
});

describe("evaluateStrongAuthGate", () => {
  describe("a member with an authenticator app", () => {
    it("refuses passkey registration from a session that only passed the first factor", async () => {
      await expect(evaluate("/passkey/verify-registration")).resolves.toBe(
        "second_factor_required",
      );
    });

    it("refuses backup codes and disabling TOTP the same way", async () => {
      await expect(evaluate("/two-factor/generate-backup-codes")).resolves.toBe(
        "second_factor_required",
      );
      await expect(evaluate("/two-factor/disable")).resolves.toBe("second_factor_required");
    });

    it("refuses an OAuth grant before the second factor", async () => {
      await expect(evaluate("/oauth2/authorize")).resolves.toBe("second_factor_required");
      await expect(evaluate("/oauth2/consent")).resolves.toBe("second_factor_required");
    });

    it("allows them once this session carries the second-factor cookie", async () => {
      const cookie = cookieHeader(sessionBoundCookie());

      await expect(evaluate("/passkey/verify-registration", { cookie })).resolves.toBe("allowed");
      await expect(evaluate("/oauth2/authorize", { cookie })).resolves.toBe("allowed");
    });

    it("allows them after a passkey sign-in, which marks the session", async () => {
      await expect(evaluate("/two-factor/disable", { passkeyMarker: true })).resolves.toBe(
        "allowed",
      );
    });

    it("allows a trusted-device cookie for the same user", async () => {
      const cookie = cookieHeader(
        signSecondFactorPayload({
          userId: USER_ID,
          trustedDevice: true,
          expiresAt: Date.now() + 60_000,
        }),
      );

      await expect(evaluate("/oauth2/consent", { cookie })).resolves.toBe("allowed");
    });

    it.each([
      ["another session's cookie", () => sessionBoundCookie({ sessionToken: "someone-else" })],
      ["another user's cookie", () => sessionBoundCookie({ userId: "auth-user-2" })],
      ["an expired cookie", () => sessionBoundCookie({ expiresAt: Date.now() - 1 })],
      ["a forged cookie", () => `${sessionBoundCookie().split(".")[0]}.forged-signature`],
    ])("does not accept %s", async (_case, build) => {
      await expect(
        evaluate("/passkey/verify-registration", { cookie: cookieHeader(build()) }),
      ).resolves.toBe("second_factor_required");
    });
  });

  describe("a member without an authenticator app", () => {
    /** This is how a member in `security_setup_required` enrolls their first factor at all. */
    it("lets factor enrollment through", async () => {
      await expect(evaluate("/two-factor/enable", { twoFactorEnabled: false })).resolves.toBe(
        "allowed",
      );
      await expect(
        evaluate("/passkey/verify-registration", { twoFactorEnabled: false }),
      ).resolves.toBe("allowed");
    });

    it("refuses an OAuth grant until some factor is set up", async () => {
      await expect(evaluate("/oauth2/authorize", { twoFactorEnabled: false })).resolves.toBe(
        "security_setup_required",
      );
    });

    it("allows an OAuth grant with a passkey enrolled", async () => {
      await expect(
        evaluate("/oauth2/authorize", { twoFactorEnabled: false, passkeys: 1 }),
      ).resolves.toBe("allowed");
    });

    it("allows an OAuth grant when local dev made security setup optional", async () => {
      await expect(
        evaluate("/oauth2/authorize", { twoFactorEnabled: false, securitySetupOptional: true }),
      ).resolves.toBe("allowed");
    });
  });

  it("never reads the database for a path it does not gate", async () => {
    const db = fakeDb({ twoFactorEnabled: true });

    await expect(
      evaluateStrongAuthGate(
        { path: "/get-session", userId: USER_ID, sessionToken: SESSION_TOKEN, cookieHeader: null },
        { db },
      ),
    ).resolves.toBe("allowed");
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("strongAuthRedirectPath", () => {
  const authorize =
    "/api/auth/oauth2/authorize?client_id=https%3A%2F%2Fclaude.ai&scope=time%3Aread";

  it("sends the browser to the second-factor step and back to the authorization", () => {
    const target = new URL(
      strongAuthRedirectPath("second_factor_required", authorize),
      "https://x",
    );

    expect(target.pathname).toBe("/two-factor");
    expect(target.searchParams.get("callbackURL")).toBe(authorize);
  });

  it("sends a member with no factor to security setup", () => {
    const target = new URL(
      strongAuthRedirectPath("security_setup_required", authorize),
      "https://x",
    );

    expect(target.pathname).toBe("/settings");
    expect(target.searchParams.get("setup")).toBe("required");
    expect(target.searchParams.get("callbackURL")).toBe(authorize);
  });
});

describe("readCookie", () => {
  it("finds a cookie among others and ignores lookalikes", () => {
    expect(
      readCookie(
        `x${SECOND_FACTOR_COOKIE_NAME}=no; ${SECOND_FACTOR_COOKIE_NAME}=yes`,
        SECOND_FACTOR_COOKIE_NAME,
      ),
    ).toBe("yes");
    expect(readCookie(null, SECOND_FACTOR_COOKIE_NAME)).toBeNull();
  });
});
