import { getLocale, getTranslations } from "next-intl/server";
import { NextResponse } from "next/server";
import { z } from "zod";

import { hasAdminAccess, requireActiveAppMemberForAction } from "@/src/server/auth/app-access";
import { authErrorStatus } from "@/src/server/auth/route-errors";
import {
  findRecords,
  lookInside,
  MAX_RECORDS,
  OPENABLE_TYPES,
  SEARCH_RESULT_TYPES,
  searchData,
  searchRateLimit,
  type SearchRecord,
} from "@/src/server/search";

const recordTypes = SEARCH_RESULT_TYPES.filter(
  (type): type is SearchRecord["type"] => type !== "my-time-entry" && type !== "time-entry",
);
const bodySchema = z.union([
  z.object({ query: z.string().trim().min(1).max(120) }),
  z.object({
    records: z
      .array(z.object({ type: z.enum(recordTypes), id: z.string().min(1).max(100) }))
      .min(1)
      .max(MAX_RECORDS),
  }),
  z.object({ inside: z.object({ type: z.enum(OPENABLE_TYPES), id: z.uuid() }) }),
]);
const headers = { "Cache-Control": "private, no-store" };

/**
 * Data for the `⌘K` palette: what a text finds, the rows of records opened before, and what is
 * inside a person or a project. What each may answer with is decided from the session alone.
 *
 * A route handler rather than a Server Action, because typing has to be able to cancel the previous
 * request. The query comes in the body, so names stay out of access logs; it is not stored.
 */
export async function POST(request: Request) {
  try {
    const access = await requireActiveAppMemberForAction();
    const verdict = searchRateLimit.check(access.member.id);

    if (!verdict.allowed) {
      return NextResponse.json(
        { error: "Too Many Requests" },
        { status: 429, headers: { ...headers, "Retry-After": String(verdict.retryAfterSeconds) } },
      );
    }

    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400, headers });
    }

    const [locale, t] = await Promise.all([getLocale(), getTranslations()]);
    const context = {
      locale,
      t: (key: string, values?: Record<string, string | number>) => t(key, values),
      viewer: {
        memberId: access.member.id,
        isAdmin: hasAdminAccess(access),
        profile: access.member.currentProfile,
      },
    };

    if ("records" in body.data) {
      const records = await findRecords({ ...context, records: body.data.records });
      return NextResponse.json({ records }, { headers });
    }
    if ("inside" in body.data) {
      const inside = await lookInside({ ...context, record: body.data.inside });
      return NextResponse.json(inside, { headers });
    }
    const groups = await searchData({ ...context, query: body.data.query });
    return NextResponse.json({ groups }, { headers });
  } catch (error) {
    const authStatus = authErrorStatus(error);
    if (authStatus === 401) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (authStatus === 403) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    console.error("[search] failed", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
