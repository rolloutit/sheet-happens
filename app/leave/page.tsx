import { notFound } from "next/navigation";
import { getLocale } from "next-intl/server";

import { AppShell } from "@/src/components/layout/AppShell";
import {
  mapMemberToShellProfile,
  mapMemberToShellRole,
  mapMemberToShellUser,
  requireActiveAppMember,
} from "@/src/server/auth/app-access";
import { getSchedulePeriods } from "@/src/server/attendance/schedules";
import {
  getAllowanceSummaries,
  getLeaveEarliestStartDate,
  getPublicHolidaysInRange,
  getSickLeaveEarliestStartDate,
  listLeaveCalendar,
  listOwnLeave,
} from "@/src/server/leave";
import { listTransferredDays } from "@/src/server/leave/transferred-workdays";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { LeaveClient } from "./LeaveClient";
import { readMonthParam, toLeaveHolidays, toLeaveView } from "./leave-page-data";

export const dynamic = "force-dynamic";

type LeavePageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

export default async function LeavePage({ searchParams }: LeavePageProps) {
  const { member } = await requireActiveAppMember("/leave");

  if (member.currentProfile !== "EMPLOYEE") {
    notFound();
  }

  const params = (await searchParams) ?? {};
  const todayIso = getTodayIsoInTimezone(member.timezone);
  const currentMonth = todayIso.slice(0, 7);
  const month = readMonthParam(params.month, currentMonth);
  const view = params.view === "list" ? "list" : "calendar";
  const thisYear = Number.parseInt(todayIso.slice(0, 4), 10);
  const sickMinDate = getSickLeaveEarliestStartDate(member.timezone);
  const viewer = { memberId: member.id, isAdmin: false };

  const [locale, calendar, own, formHolidays, schedule, transferredDays, allowances] =
    await Promise.all([
      getLocale(),
      listLeaveCalendar({ month, viewer }),
      listOwnLeave({ memberId: member.id, today: todayIso }),
      // From the earliest sick leave on, which in January reaches back into last year.
      getPublicHolidaysInRange(sickMinDate, `${thisYear + 1}-12-31`),
      getSchedulePeriods(member.id),
      listTransferredDays(),
      Promise.all(
        [thisYear, thisYear + 1].map((year) =>
          getAllowanceSummaries({ memberIds: [member.id], year, today: todayIso }),
        ),
      ),
    ]);
  // Next year shows once it has an allowance or a planned vacation; this year always shows.
  const allowanceYears = allowances
    .flat()
    .filter(
      (summary) =>
        summary.year === thisYear ||
        summary.allowanceHalfDays !== null ||
        summary.plannedHalfDays > 0,
    );

  return (
    <AppShell
      current="leave"
      role={mapMemberToShellRole(member)}
      profile={mapMemberToShellProfile(member)}
      user={mapMemberToShellUser(member)}
    >
      <LeaveClient
        view={view}
        month={month}
        currentMonth={currentMonth}
        todayIso={todayIso}
        calendarLeaves={calendar.items.map(toLeaveView)}
        holidays={toLeaveHolidays(calendar.holidays, locale)}
        workedDates={transferredDays.map(({ workedDate }) => workedDate)}
        ownSummary={calendar.ownSummary}
        upcoming={own.upcoming.map(toLeaveView)}
        past={own.past.map(toLeaveView)}
        minDate={getLeaveEarliestStartDate(member.timezone)}
        sickMinDate={sickMinDate}
        formHolidayDates={formHolidays.map(({ date }) => date)}
        memberId={member.id}
        schedule={schedule.map(({ preset, validFrom, validTo, transferredDays }) => ({
          preset,
          validFrom,
          validTo,
          transferredDays,
        }))}
        allowances={allowanceYears}
      />
    </AppShell>
  );
}
