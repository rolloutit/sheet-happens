import { AppShell } from "@/src/components/layout/AppShell";
import {
  ATTENDANCE_MIN_YEAR,
  AttendanceError,
  getAttendanceOverview,
  parseAttendancePeriod,
} from "@/src/server/attendance/attendance";
import { listMembersWithUnreviewedSchedule } from "@/src/server/attendance/schedules";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import { getAllowanceSummaries } from "@/src/server/leave";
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

  const [overview, unreviewed] = await Promise.all([
    getAttendanceOverview(period),
    listMembersWithUnreviewedSchedule(),
  ]);

  const names = new Map<string, string>();
  for (const { month } of overview.months) {
    for (const column of month.members) {
      names.set(column.memberId, `${column.lastName} ${column.firstName}`.trim());
    }
  }
  const allowances = await getAllowanceSummaries({
    memberIds: [...names.keys()],
    year: period.year,
    today: todayIso,
  });

  const months: AttendanceMonthView[] = overview.months.map(({ month, hash, acknowledged }) => ({
    ...month,
    hash,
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
        withoutAllowanceNames={allowances
          .filter(({ allowanceHalfDays }) => allowanceHalfDays === null)
          .map(({ memberId }) => names.get(memberId) ?? memberId)}
      />
    </AppShell>
  );
}
