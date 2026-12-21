import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { authSecret } from "./auth-secret";

/**
 * The signed `sheet_happens_2fa` cookie, without `next/headers`.
 *
 * Pages and Server Actions read it through `second-factor.ts`, which owns the Next cookie store. The
 * Better Auth before-hook in `auth.ts` has no such store — it sees the raw `Cookie` header of the
 * request it is gating, which may be an in-process `auth.api` call — so the signing and checking live
 * here, where both can reach them.
 */
export const SECOND_FACTOR_COOKIE_NAME = "sheet_happens_2fa";

export type SecondFactorPayload = {
  userId: string;
  tokenHash?: string;
  trustedDevice?: boolean;
  expiresAt: number;
};

export function isSecondFactorCookieSatisfied(
  cookieValue: string | null | undefined,
  input: { userId: string; sessionToken: string },
  now = Date.now(),
) {
  if (!cookieValue) return false;

  const payload = verifySecondFactorCookie(cookieValue);

  if (!payload) return false;

  if (payload.expiresAt <= now) return false;

  if (payload.userId !== input.userId) return false;

  if (payload.trustedDevice) return true;

  return payload.tokenHash === hashSessionToken(input.sessionToken);
}

export function signSecondFactorPayload(payload: SecondFactorPayload) {
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", authSecret).update(encodedPayload).digest("base64url");

  return `${encodedPayload}.${signature}`;
}

export function hashSessionToken(token: string) {
  return createHash("sha256").update(token).digest("base64url");
}

/** Reads one cookie out of a raw `Cookie` header. Values are taken verbatim, as they were set. */
export function readCookie(cookieHeader: string | null | undefined, name: string) {
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");

    if (separator === -1) continue;

    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }

  return null;
}

function verifySecondFactorCookie(value: string) {
  const [encodedPayload, signature] = value.split(".");

  if (!encodedPayload || !signature) return null;

  const expectedSignature = createHmac("sha256", authSecret)
    .update(encodedPayload)
    .digest("base64url");

  if (!safeEqual(signature, expectedSignature)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as Partial<SecondFactorPayload>;

    if (typeof parsed.userId !== "string" || typeof parsed.expiresAt !== "number") {
      return null;
    }

    if (parsed.trustedDevice === true) {
      return {
        userId: parsed.userId,
        trustedDevice: true,
        expiresAt: parsed.expiresAt,
      };
    }

    if (typeof parsed.tokenHash !== "string") {
      return null;
    }

    return parsed as SecondFactorPayload;
  } catch {
    return null;
  }
}

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}
