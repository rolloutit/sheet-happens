import { NextResponse } from "next/server";

import {
  AttendanceError,
  loadAttendanceMonths,
  parseAttendancePeriod,
  recordAttendanceDownload,
} from "@/src/server/attendance/attendance";
import {
  getAttendanceXlsxLabels,
  parseAttendanceLocale,
} from "@/src/server/attendance/attendance-labels";
import { getPayrollSettings } from "@/src/server/attendance/payroll-settings";
import {
  attendanceFilename,
  writeAttendanceWorkbook,
} from "@/src/server/attendance/attendance-xlsx";
import {
  requireAdminAppMember,
  requireAdminAppMemberForAction,
} from "@/src/server/auth/app-access";
import { authErrorStatus } from "@/src/server/auth/route-errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The attendance record as xlsx: `GET ?year=2027&months=1,2` (`&lang=hu|en` overrides the settings' language). Admin only, since it holds
 * sick-leave days. A download is audited but acknowledges nothing; that takes the explicit
 * "Láttam" action on the screen.
 */
export async function GET(request: Request) {
  let adminId: string;

  try {
    const access =
      request.headers.get("Sec-Fetch-Dest") === "document"
        ? await requireAdminAppMember("/admin/attendance")
        : await requireAdminAppMemberForAction();
    adminId = access.member.id;
  } catch (error) {
    const status = authErrorStatus(error);
    if (status) return new Response(null, { status });
    throw error;
  }

  const params = new URL(request.url).searchParams;
  let period: { year: number; months: number[] };
  try {
    period = parseAttendancePeriod(params.get("year"), params.get("months"));
  } catch (error) {
    if (error instanceof AttendanceError) return text(error.message, 400);
    throw error;
  }

  const loaded = await loadAttendanceMonths(period);
  if (loaded.missingHolidayYears.length > 0) {
    // Without the holiday calendar the record would list holidays as workdays.
    return text("The public holiday calendar for this year is not available yet.", 409);
  }

  const settings = await getPayrollSettings();
  const buffer = await writeAttendanceWorkbook({
    months: loaded.months,
    labels: await getAttendanceXlsxLabels(
      parseAttendanceLocale(params.get("lang") ?? settings.language),
      settings,
    ),
  });
  await recordAttendanceDownload({
    ...period,
    actorMemberId: adminId,
    requestMetadata: {
      ipAddress: request.headers.get("x-forwarded-for"),
      userAgent: request.headers.get("user-agent"),
    },
  });

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="${attendanceFilename(period.year, period.months)}"`,
      "Content-Length": String(buffer.byteLength),
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function text(message: string, status: number) {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
