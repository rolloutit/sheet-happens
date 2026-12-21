import {
  requireAdminAppMember,
  requireAdminAppMemberForAction,
} from "@/src/server/auth/app-access";
import { authErrorStatus } from "@/src/server/auth/route-errors";
import { buildSickNoteZip, parseSickNoteMonth, SickNoteError } from "@/src/server/leave";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * A month's sick notes as one zip: `GET ?month=2026-12`. Admin only, since every file is health
 * data, and every download is audited.
 */
export async function GET(request: Request) {
  let adminId: string;

  try {
    const access =
      request.headers.get("Sec-Fetch-Dest") === "document"
        ? await requireAdminAppMember("/dashboard")
        : await requireAdminAppMemberForAction();
    adminId = access.member.id;
  } catch (error) {
    const status = authErrorStatus(error);
    if (status) return new Response(null, { status });
    throw error;
  }

  const period = parseSickNoteMonth(new URL(request.url).searchParams.get("month") ?? "");
  if (!period) return text("Choose a month as YYYY-MM.", 400);

  try {
    const zip = await buildSickNoteZip({
      ...period,
      actorMemberId: adminId,
      requestMetadata: {
        ipAddress: request.headers.get("x-forwarded-for"),
        userAgent: request.headers.get("user-agent"),
      },
    });
    return new Response(new Uint8Array(zip.content), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${zip.filename}"`,
        "Content-Length": String(zip.content.byteLength),
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    if (error instanceof SickNoteError && error.code === "EMPTY") {
      return text("This month has no sick note yet.", 404);
    }
    if (error instanceof SickNoteError && error.code === "TOO_LARGE") {
      return text("This month's sick notes are too large to download at once.", 413);
    }
    throw error;
  }
}

function text(message: string, status: number) {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}
