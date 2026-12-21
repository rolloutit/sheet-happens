/**
 * The Better Auth secret, on its own.
 *
 * `second-factor.ts` signs its cookie with this secret, and `auth.ts` now reads that cookie in a
 * before-hook. Keeping the secret here, rather than exported from `auth.ts`, is what stops those two
 * modules from importing each other.
 */
const developmentFallbackSecret =
  "sheet-happens-local-dev-only-auth-secret-please-set-better-auth-secret";

export const authSecret = getAuthSecret();

function getAuthSecret() {
  if (process.env.BETTER_AUTH_SECRET) {
    return process.env.BETTER_AUTH_SECRET;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("BETTER_AUTH_SECRET is required in production.");
  }

  return developmentFallbackSecret;
}
