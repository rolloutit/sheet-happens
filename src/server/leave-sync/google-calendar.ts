import { createSign } from "node:crypto";

import type { GoogleServiceAccount } from "./config";
import type { OutOfOfficeEvent } from "./content";

/**
 * Google Calendar out-of-office events, written into the member's own primary calendar by a
 * service account with domain-wide delegation (scope `calendar.events` only).
 *
 * Plain `fetch` and `node:crypto` rather than `googleapis`: the whole surface is one token
 * exchange and three event calls. What the API accepts was verified against a live Workspace
 * calendar (see `docs/domain-model.md`, Leave → External channels):
 *
 * - out-of-office events live only on primary calendars and cannot be all-day;
 * - they must not carry a `description`, so the leave id rides in `extendedProperties.private`;
 * - `eventType` cannot be patched, and a deleted event keeps its id as `cancelled`, so publishing
 *   a leave again under the same id is a patch back to `confirmed`, never a second insert.
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const REQUEST_TIMEOUT_MS = 10_000;
/** A token is renewed this long before Google says it expires. */
const TOKEN_EXPIRY_MARGIN_MS = 60_000;

export type GoogleCalendarDeps = {
  fetch?: typeof fetch;
  now?: Date;
};

export class GoogleCalendarError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    /** The token endpoint's `error` and `error_description`, when the token exchange failed. */
    readonly oauthError: { code: string; description: string } | null = null,
  ) {
    super(message);
    this.name = "GoogleCalendarError";
  }
}

/**
 * True when Google refused to act as the calendar owner because no such Workspace user exists:
 * a plus address (`name+tag@`), a group or a deleted account. Retrying cannot change that answer.
 * Other `invalid_grant` causes (a revoked key, a clock skew) are not this and stay retryable.
 */
export function isUnknownCalendarUser(error: unknown) {
  return (
    error instanceof GoogleCalendarError &&
    error.oauthError?.code === "invalid_grant" &&
    /invalid email or user id/i.test(error.oauthError.description)
  );
}

const tokenCache = new Map<string, { accessToken: string; expiresAt: number }>();

/** Test hook: forget cached tokens between cases. */
export function resetGoogleTokenCache() {
  tokenCache.clear();
}

/** The RS256 JWT a service account signs to act as `subject` (RFC 7523 bearer grant). */
export function signDelegationJwt(
  serviceAccount: GoogleServiceAccount,
  subject: string,
  nowSeconds: number,
) {
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(
    JSON.stringify({
      iss: serviceAccount.clientEmail,
      sub: subject,
      scope: CALENDAR_SCOPE,
      aud: TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3_600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${signer.sign(serviceAccount.privateKey, "base64url")}`;
}

export async function getDelegatedAccessToken(
  serviceAccount: GoogleServiceAccount,
  subject: string,
  deps: GoogleCalendarDeps = {},
) {
  const now = (deps.now ?? new Date()).getTime();
  const cacheKey = `${serviceAccount.clientEmail}:${subject.toLowerCase()}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt - TOKEN_EXPIRY_MARGIN_MS > now) return cached.accessToken;

  const response = await (deps.fetch ?? fetch)(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: signDelegationJwt(serviceAccount, subject, Math.floor(now / 1_000)),
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;

  if (!response.ok || typeof body.access_token !== "string") {
    // `unauthorized_client` here means the Workspace admin has not (yet) granted the delegation.
    throw new GoogleCalendarError(
      `Token exchange for ${subject} failed: ${String(body.error ?? response.status)}${
        body.error_description ? ` – ${String(body.error_description)}` : ""
      }`,
      response.status,
      typeof body.error === "string"
        ? {
            code: body.error,
            description: typeof body.error_description === "string" ? body.error_description : "",
          }
        : null,
    );
  }

  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3_600;
  tokenCache.set(cacheKey, { accessToken: body.access_token, expiresAt: now + expiresIn * 1_000 });
  return body.access_token;
}

type EventTarget = {
  serviceAccount: GoogleServiceAccount;
  /** The member whose primary calendar holds the event. */
  calendarOwner: string;
  eventId: string;
};

/**
 * Creates the event, or brings an existing one (live or `cancelled`) in line with the leave.
 * `exists` says whether this leave was published before, which picks the call to try first.
 */
export async function upsertOutOfOfficeEvent(
  input: EventTarget & { event: OutOfOfficeEvent; leaveId: string; exists: boolean },
  deps: GoogleCalendarDeps = {},
) {
  const token = await getDelegatedAccessToken(input.serviceAccount, input.calendarOwner, deps);
  const fields = {
    summary: input.event.summary,
    start: input.event.start,
    end: input.event.end,
    transparency: "opaque",
    outOfOfficeProperties: {
      autoDeclineMode: "declineOnlyNewConflictingInvitations",
      declineMessage: input.event.declineMessage,
    },
    extendedProperties: { private: { sheetHappensLeaveId: input.leaveId } },
  };

  if (input.exists) {
    const patched = await patchEvent(token, input.eventId, fields, deps);
    if (patched !== "missing") return;
  }

  const inserted = await callCalendar(
    token,
    "POST",
    EVENTS_URL,
    { id: input.eventId, eventType: "outOfOffice", ...fields },
    deps,
  );
  if (inserted.ok) return;
  if (inserted.status !== 409) throw await toError(inserted, `insert ${input.eventId}`);

  // The id is taken: an earlier attempt whose answer was lost, or this leave's own deleted event.
  const patched = await patchEvent(token, input.eventId, fields, deps);
  if (patched === "missing") {
    throw new GoogleCalendarError(
      `Event ${input.eventId} is neither insertable nor patchable.`,
      409,
    );
  }
}

/** Removes the event; one that is already gone counts as removed. */
export async function deleteOutOfOfficeEvent(input: EventTarget, deps: GoogleCalendarDeps = {}) {
  const token = await getDelegatedAccessToken(input.serviceAccount, input.calendarOwner, deps);
  const response = await callCalendar(
    token,
    "DELETE",
    `${EVENTS_URL}/${encodeURIComponent(input.eventId)}`,
    null,
    deps,
  );
  if (response.ok || response.status === 404 || response.status === 410) return;
  throw await toError(response, `delete ${input.eventId}`);
}

async function patchEvent(
  token: string,
  eventId: string,
  fields: Record<string, unknown>,
  deps: GoogleCalendarDeps,
) {
  const response = await callCalendar(
    token,
    "PATCH",
    `${EVENTS_URL}/${encodeURIComponent(eventId)}`,
    // `confirmed` revives an event that was deleted earlier; on a live event it changes nothing.
    { ...fields, status: "confirmed" },
    deps,
  );
  if (response.ok) return "patched" as const;
  if (response.status === 404 || response.status === 410) return "missing" as const;
  throw await toError(response, `patch ${eventId}`);
}

function callCalendar(
  token: string,
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  body: Record<string, unknown> | null,
  deps: GoogleCalendarDeps,
) {
  return (deps.fetch ?? fetch)(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function toError(response: Response, action: string) {
  const body = (await response.json().catch(() => ({}))) as {
    error?: { message?: string };
  };
  return new GoogleCalendarError(
    `Google Calendar ${action} failed (${response.status}): ${body.error?.message ?? response.statusText}`,
    response.status,
  );
}

function base64Url(value: string) {
  return Buffer.from(value, "utf8").toString("base64url");
}
