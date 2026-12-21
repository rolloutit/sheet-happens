import { NextResponse } from "next/server";

import { createAttendanceExportReadUrl } from "@/src/server/attendance/attendance-send";
import {
  requireAdminAppMember,
  requireAdminAppMemberForAction,
  type ActiveAppAccess,
} from "@/src/server/auth/app-access";
import { authErrorStatus } from "@/src/server/auth/route-errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type AttendanceExportRouteContext = {
  params: Promise<{ exportId: string }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The workbook a send attached, exactly as it went out. Admin only, audited, and served as a
 * short-lived signed URL like a sick note, since it holds sick-leave days.
 */
export async function GET(request: Request, { params }: AttendanceExportRouteContext) {
  const { exportId } = await params;

  let access: ActiveAppAccess;
  try {
    access =
      request.headers.get("Sec-Fetch-Dest") === "document"
        ? await requireAdminAppMember("/admin/attendance")
        : await requireAdminAppMemberForAction();
  } catch (error) {
    const authStatus = authErrorStatus(error);
    if (authStatus) return new Response(null, { status: authStatus });
    throw error;
  }

  if (!UUID.test(exportId)) return new Response(null, { status: 404 });

  const signedUrl = await createAttendanceExportReadUrl({
    exportId,
    actorMemberId: access.member.id,
    requestMetadata: {
      ipAddress: request.headers.get("x-forwarded-for"),
      userAgent: request.headers.get("user-agent"),
    },
  });
  if (!signedUrl) return new Response(null, { status: 404 });

  return NextResponse.redirect(signedUrl, {
    headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
  });
}
