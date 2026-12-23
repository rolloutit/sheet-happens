import { getLocale, getTranslations } from "next-intl/server";
import { NextResponse } from "next/server";
import { z } from "zod";

import { hasAdminAccess, requireActiveAppMemberForAction } from "@/src/server/auth/app-access";
import { authErrorStatus } from "@/src/server/auth/route-errors";
import { searchData, searchRateLimit } from "@/src/server/search";

const bodySchema = z.object({ query: z.string().trim().min(1).max(120) });
const headers = { "Cache-Control": "private, no-store" };

/**
 * Data search for the `⌘K` palette.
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
    const groups = await searchData({
      query: body.data.query,
      locale,
      t: (key, values) => t(key, values),
      viewer: {
        memberId: access.member.id,
        isAdmin: hasAdminAccess(access),
        profile: access.member.currentProfile,
      },
    });

    return NextResponse.json({ groups }, { headers });
  } catch (error) {
    const authStatus = authErrorStatus(error);
    if (authStatus === 401) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (authStatus === 403) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    console.error("[search] failed", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
