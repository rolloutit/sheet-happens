/**
 * The client address for API audit rows. `X-Forwarded-For` is a list each proxy appends to, so its
 * left end is whatever the client chose to send; the right-most entry is the one our own edge proxy
 * (Railway, or Caddy when self-hosted, `docs/self-hosting.md`) added for the connection it accepted.
 * One trusted proxy is the supported setup, so that entry is taken.
 */
export function clientIpFromHeaders(headers: Headers): string | null {
  const forwarded = headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  return forwarded?.at(-1) ?? headers.get("x-real-ip")?.trim() ?? null;
}
