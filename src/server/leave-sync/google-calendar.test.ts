import { createVerify, generateKeyPairSync } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  deleteOutOfOfficeEvent,
  getDelegatedAccessToken,
  GoogleCalendarError,
  isUnknownCalendarUser,
  resetGoogleTokenCache,
  signDelegationJwt,
  upsertOutOfOfficeEvent,
} from "./google-calendar";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const serviceAccount = {
  clientEmail: "leave-calendar-sync@example.iam.gserviceaccount.com",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
const now = new Date("2026-12-21T09:00:00.000Z");
const event = {
  summary: "Eszter Anna – OoO",
  start: { dateTime: "2027-01-04T08:00:00", timeZone: "Europe/Budapest" },
  end: { dateTime: "2027-01-08T18:00:00", timeZone: "Europe/Budapest" },
  declineMessage: "I'm out of office and will reply when I'm back.",
};
const target = {
  serviceAccount,
  calendarOwner: "anna@example.com",
  eventId: "sh0f1e2d3c4b5a69788796a5b4c3d2e1f0",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Answers the token exchange, then the queued Calendar responses in order. */
function fakeGoogle(...calendarResponses: Response[]) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    if (href === "https://oauth2.googleapis.com/token") {
      return json(200, { access_token: "token-1", expires_in: 3600 });
    }
    calls.push({
      url: href,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    const next = calendarResponses.shift();
    if (!next) throw new Error(`Unexpected call ${init?.method} ${href}`);
    return next;
  });
  return { fetch: fetchMock as unknown as typeof fetch, calls, fetchMock };
}

beforeEach(() => resetGoogleTokenCache());

describe("delegation token", () => {
  it("signs an RS256 assertion acting as the calendar owner, scoped to calendar events", () => {
    const jwt = signDelegationJwt(serviceAccount, "anna@example.com", 1_800_000_000);
    const [header, claims, signature] = jwt.split(".");

    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: serviceAccount.clientEmail,
      sub: "anna@example.com",
      scope: "https://www.googleapis.com/auth/calendar.events",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${header}.${claims}`);
    expect(verifier.verify(publicKey, signature, "base64url")).toBe(true);
  });

  it("reuses a token until shortly before it expires", async () => {
    const google = fakeGoogle();
    await getDelegatedAccessToken(serviceAccount, "anna@example.com", { fetch: google.fetch, now });
    await getDelegatedAccessToken(serviceAccount, "anna@example.com", {
      fetch: google.fetch,
      now: new Date(now.getTime() + 30 * 60_000),
    });
    expect(google.fetchMock).toHaveBeenCalledTimes(1);

    await getDelegatedAccessToken(serviceAccount, "anna@example.com", {
      fetch: google.fetch,
      now: new Date(now.getTime() + 59 * 60_000 + 30_000),
    });
    expect(google.fetchMock).toHaveBeenCalledTimes(2);
  });

  it("says when the Workspace has not granted the delegation", async () => {
    const fetchMock = vi.fn(async () =>
      json(401, { error: "unauthorized_client", error_description: "Client is unauthorized" }),
    );
    await expect(
      getDelegatedAccessToken(serviceAccount, "anna@example.com", {
        fetch: fetchMock as unknown as typeof fetch,
        now,
      }),
    ).rejects.toThrow(/unauthorized_client – Client is unauthorized/);
  });

  it("keeps Google's error code and description for the caller to judge", async () => {
    const fetchMock = vi.fn(async () =>
      json(400, { error: "invalid_grant", error_description: "Invalid email or User ID" }),
    );
    const failure = await getDelegatedAccessToken(serviceAccount, "anna+test@example.com", {
      fetch: fetchMock as unknown as typeof fetch,
      now,
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(GoogleCalendarError);
    expect(failure).toMatchObject({
      status: 400,
      oauthError: { code: "invalid_grant", description: "Invalid email or User ID" },
    });
    expect(isUnknownCalendarUser(failure)).toBe(true);
  });
});

describe("telling a missing Workspace user from other refusals", () => {
  const refusal = (code: string, description: string) =>
    new GoogleCalendarError("Token exchange failed", 400, { code, description });

  it("recognizes only invalid_grant with Google's unknown-user description", () => {
    expect(isUnknownCalendarUser(refusal("invalid_grant", "Invalid email or User ID"))).toBe(true);
    expect(isUnknownCalendarUser(refusal("invalid_grant", "invalid email or user id"))).toBe(true);
  });

  it("leaves a revoked key, a missing delegation and other errors retryable", () => {
    expect(isUnknownCalendarUser(refusal("invalid_grant", "Invalid JWT Signature."))).toBe(false);
    expect(isUnknownCalendarUser(refusal("unauthorized_client", "Invalid email or User ID"))).toBe(
      false,
    );
    expect(isUnknownCalendarUser(new GoogleCalendarError("Calendar API 500", 500))).toBe(false);
    expect(isUnknownCalendarUser(new Error("Invalid email or User ID"))).toBe(false);
  });
});

describe("out-of-office event", () => {
  it("inserts a first-time event with its fixed id and the out-of-office type", async () => {
    const google = fakeGoogle(json(200, { id: target.eventId }));
    await upsertOutOfOfficeEvent(
      { ...target, event, leaveId: "leave-1", exists: false },
      { fetch: google.fetch, now },
    );

    expect(google.calls).toEqual([
      {
        url: "https://www.googleapis.com/calendar/v3/calendars/primary/events",
        method: "POST",
        body: {
          id: target.eventId,
          eventType: "outOfOffice",
          summary: "Eszter Anna – OoO",
          start: event.start,
          end: event.end,
          transparency: "opaque",
          outOfOfficeProperties: {
            autoDeclineMode: "declineOnlyNewConflictingInvitations",
            declineMessage: event.declineMessage,
          },
          extendedProperties: { private: { sheetHappensLeaveId: "leave-1" } },
        },
      },
    ]);
    // Google rejects an out-of-office event with a description.
    expect(google.calls[0]?.body).not.toHaveProperty("description");
  });

  it("patches an event it published before, never changing its type", async () => {
    const google = fakeGoogle(json(200, {}));
    await upsertOutOfOfficeEvent(
      { ...target, event, leaveId: "leave-1", exists: true },
      { fetch: google.fetch, now },
    );

    expect(google.calls).toHaveLength(1);
    expect(google.calls[0]).toMatchObject({
      method: "PATCH",
      url: `https://www.googleapis.com/calendar/v3/calendars/primary/events/${target.eventId}`,
      body: { status: "confirmed", start: event.start, end: event.end },
    });
    expect(google.calls[0]?.body).not.toHaveProperty("eventType");
  });

  it("patches the taken id back to life when the insert finds it already there", async () => {
    const google = fakeGoogle(json(409, { error: { message: "duplicate" } }), json(200, {}));
    await upsertOutOfOfficeEvent(
      { ...target, event, leaveId: "leave-1", exists: false },
      { fetch: google.fetch, now },
    );
    expect(google.calls.map((call) => call.method)).toEqual(["POST", "PATCH"]);
    expect(google.calls[1]?.body).toMatchObject({ status: "confirmed" });
  });

  it("inserts when the event it expected is gone", async () => {
    const google = fakeGoogle(json(404, {}), json(200, {}));
    await upsertOutOfOfficeEvent(
      { ...target, event, leaveId: "leave-1", exists: true },
      { fetch: google.fetch, now },
    );
    expect(google.calls.map((call) => call.method)).toEqual(["PATCH", "POST"]);
  });

  it("surfaces Google's message on any other error", async () => {
    const google = fakeGoogle(
      json(400, { error: { message: "An out of office event must not have a description." } }),
    );
    await expect(
      upsertOutOfOfficeEvent(
        { ...target, event, leaveId: "leave-1", exists: false },
        { fetch: google.fetch, now },
      ),
    ).rejects.toThrow("Google Calendar insert");
  });

  it("deletes an event, and takes one already gone as deleted", async () => {
    const gone = fakeGoogle(json(410, {}));
    await expect(deleteOutOfOfficeEvent(target, { fetch: gone.fetch, now })).resolves.toBe(
      undefined,
    );
    expect(gone.calls[0]?.method).toBe("DELETE");

    const failing = fakeGoogle(json(500, { error: { message: "backend" } }));
    await expect(deleteOutOfOfficeEvent(target, { fetch: failing.fetch, now })).rejects.toThrow(
      "(500): backend",
    );
  });
});
