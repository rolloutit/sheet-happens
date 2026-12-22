import { AppShell } from "@/src/components/layout/AppShell";
import {
  ATTENDANCE_MIN_YEAR,
  AttendanceError,
  getAttendanceOverview,
  parseAttendancePeriod,
} from "@/src/server/attendance/attendance";
import {
  attendanceSendBlockers,
  combinedAttendanceHash,
  listAttendanceExports,
} from "@/src/server/attendance/attendance-send";
import { loadAttendanceLogged } from "@/src/server/attendance/attendance-logged";
import { attendanceFilename } from "@/src/server/attendance/attendance-xlsx";
import { getPayrollSettings } from "@/src/server/attendance/payroll-settings";
import {
  listMembersWithUnreviewedSchedule,
  listSchedulePeriods,
} from "@/src/server/attendance/schedules";
import { renderAttendanceSubject, renderAttendanceTemplate } from "@/src/lib/attendance-templates";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getAllowanceSummaries } from "@/src/server/leave";
import { getPublicHolidaysInRange } from "@/src/server/leave/holidays";
import { listTransferredDays } from "@/src/server/leave/transferred-workdays";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { AttendanceClient, type AttendanceMonthView } from "./AttendanceClient";

export const dynamic = "force-dynamic";

type AttendancePageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function AttendancePage({ searchParams }: AttendancePageProps) {
  const { member } = await requireAdminAppMember("/admin/attendance");
  const params = (await searchParams) ?? {};
  const todayIso = getTodayIsoInTimezone(member.timezone);
  const thisYear = Number.parseInt(todayIso.slice(0, 4), 10);
  const thisMonth = Number.parseInt(todayIso.slice(5, 7), 10);
  const years = Array.from(
    { length: thisYear + 2 - ATTENDANCE_MIN_YEAR },
    (_, index) => ATTENDANCE_MIN_YEAR + index,
  );

  let period: { year: number; months: number[] };
  try {
    period = parseAttendancePeriod(first(params.year), first(params.months));
    if (!years.includes(period.year)) throw new AttendanceError("Out of range.", "INVALID_PERIOD");
  } catch (error) {
    if (!(error instanceof AttendanceError)) throw error;
    period = { year: thisYear, months: [thisMonth] };
  }

  const [overview, unreviewed, settings, exports] = await Promise.all([
    getAttendanceOverview(period),
    listMembersWithUnreviewedSchedule(),
    getPayrollSettings(),
    listAttendanceExports(period.year),
  ]);
  const templateInput = { year: period.year, months: period.months, language: settings.language };

  const names = new Map<string, string>();
  for (const { month } of overview.months) {
    for (const column of month.members) {
      names.set(column.memberId, `${column.lastName} ${column.firstName}`.trim());
    }
  }
  const [allowances, logged, schedules, holidays, transferredDays] = await Promise.all([
    getAllowanceSummaries({ memberIds: [...names.keys()], year: period.year, today: todayIso }),
    loadAttendanceLogged({
      year: period.year,
      months: period.months,
      memberIds: [...names.keys()],
    }),
    listSchedulePeriods([...names.keys()]),
    // The leave form counts workdays live; a leave may run into the next year.
    getPublicHolidaysInRange(`${period.year}-01-01`, `${period.year + 1}-12-31`),
    listTransferredDays(),
  ]);

  const months: AttendanceMonthView[] = overview.months.map(({ month, hash, acknowledged }) => ({
    ...month,
    hash,
    logged: logged.get(month.month) ?? {},
    acknowledged: acknowledged ? { ...acknowledged, at: acknowledged.at.toISOString() } : null,
  }));

  return (
    <AppShell
      current="attendance"
      role="admin"
      profile={mapMemberToShellProfile(member)}
      user={mapMemberToShellUser(member)}
    >
      <AttendanceClient
        year={period.year}
        selectedMonths={period.months}
        years={years}
        months={months}
        timezone={member.timezone}
        missingHolidayYears={overview.missingHolidayYears}
        unreviewedNames={unreviewed.map(({ name }) => name)}
        leaveForm={{
          holidayDates: holidays.map(({ date }) => date),
          schedules: Object.fromEntries(
            [...schedules].map(([memberId, periods]) => [
              memberId,
              periods.map(({ preset, validFrom, validTo, transferredDays }) => ({
                preset,
                validFrom,
                validTo,
                transferredDays,
              })),
            ]),
          ),
          remaining: Object.fromEntries(
            allowances.map((summary) => [
              summary.memberId,
              { [period.year]: summary.remainingHalfDays },
            ]),
          ),
        }}
        withoutAllowanceNames={allowances
          .filter(({ allowanceHalfDays }) => allowanceHalfDays === null)
          .map(({ memberId }) => names.get(memberId) ?? memberId)}
        sendDraft={{
          year: period.year,
          months: period.months,
          hash: combinedAttendanceHash(overview.months.map(({ hash }) => hash)),
          recipients: settings.accountantEmails,
          cc: settings.ccEmails,
          subject: renderAttendanceSubject(settings.subjectTemplate, templateInput),
          body: renderAttendanceTemplate(settings.bodyTemplate, templateInput),
          filename: attendanceFilename(period.year, period.months),
          blockers: attendanceSendBlockers({
            settings,
            missingHolidayYears: overview.missingHolidayYears,
          }),
        }}
        transferredDays={transferredDays.filter(
          ({ workedDate, restDate }) =>
            workedDate.startsWith(`${period.year}-`) || restDate.startsWith(`${period.year}-`),
        )}
        exports={exports.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
          finishedAt: row.finishedAt?.toISOString() ?? null,
        }))}
      />
    </AppShell>
  );
}
