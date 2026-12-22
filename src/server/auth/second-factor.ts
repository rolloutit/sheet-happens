import { cookies } from "next/headers";

import {
  hashSessionToken,
  isSecondFactorCookieSatisfied,
  SECOND_FACTOR_COOKIE_NAME,
  signSecondFactorPayload,
  type SecondFactorPayload,
} from "./second-factor-cookie";

const betterAuthSecondFactorCookieNames = [
  "better-auth.two_factor",
  "__Secure-better-auth.two_factor",
];
const sessionBoundMaxAgeSeconds = 7 * 24 * 60 * 60;
const trustedDeviceMaxAgeSeconds = 30 * 24 * 60 * 60;

export async function hasSatisfiedSecondFactor(input: { userId: string; sessionToken: string }) {
  const cookieStore = await cookies();

  return isSecondFactorCookieSatisfied(cookieStore.get(SECOND_FACTOR_COOKIE_NAME)?.value, input);
}

export async function setSecondFactorCookie(input: {
  userId: string;
  sessionToken: string;
  trustDevice?: boolean;
}) {
  const trustedDevice = input.trustDevice === true;
  const maxAge = trustedDevice ? trustedDeviceMaxAgeSeconds : sessionBoundMaxAgeSeconds;
  const payload: SecondFactorPayload = {
    userId: input.userId,
    ...(trustedDevice
      ? {
          trustedDevice: true,
        }
      : {
          tokenHash: hashSessionToken(input.sessionToken),
        }),
    expiresAt: Date.now() + maxAge * 1000,
  };
  const cookieStore = await cookies();

  cookieStore.set(SECOND_FACTOR_COOKIE_NAME, signSecondFactorPayload(payload), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  });
}

export async function hasPendingBetterAuthSecondFactorChallenge() {
  const cookieStore = await cookies();

  return betterAuthSecondFactorCookieNames.some((cookieName) =>
    Boolean(cookieStore.get(cookieName)),
  );
}

export async function clearSecondFactorCookie() {
  const cookieStore = await cookies();

  cookieStore.delete(SECOND_FACTOR_COOKIE_NAME);
}
