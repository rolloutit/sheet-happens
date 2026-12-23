import { getLocale } from "next-intl/server";

import { AppShell } from "@/src/components/layout/AppShell";
import {
  mapMemberToShellProfile,
  mapMemberToShellUser,
  requireAdminAppMember,
} from "@/src/server/auth/app-access";
import {
  listMembersWithUnreviewedSchedule,
  listSchedulePeriods,
} from "@/src/server/attendance/schedules";
import {
  getAllowanceSummaries,
  getPublicHolidaysInRange,
  listCancelledAfterRegistration,
  listLeaveForAdmin,
  normalizeAdminLeaveFilters,
} from "@/src/server/leave";
import { listTransferredDays } from "@/src/server/leave/transferred-workdays";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";
import { toLeaveHolidays } from "@/app/leave/leave-page-data";
import { AdminLeaveClient } from "./AdminLeaveClient";

export const dynamic = "force-dynamic";

type AdminLeavePageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

/** A month never holds more leave than this; the calendar asks for all of it at once. */
const CALENDAR_PAGE_SIZE = 1000;

export default async function AdminLeavePage({ searchParams }: AdminLeavePageProps) {
  const { member } = await requireAdminAppMember("/admin/leave");
  const params = (await searchParams) ?? {};
  const view = params.view === "calendar" ? "calendar" : "list";
  const todayIso = getTodayIsoInTimezone(member.timezone);
  const currentMonth = todayIso.slice(0, 7);
  const parsed = normalizeAdminLeaveFilters(params);
  // The calendar always shows one month and everyone in it, whatever the HR state.
  const filters =
    view === "calendar"
      ? { ...parsed, month: parsed.month ?? currentMonth, hr: "all" as const, page: 1 }
      : parsed;
  const thisYear = Number.parseInt(todayIso.slice(0, 4), 10);
  const calendarMonth = filters.month ?? currentMonth;
  // The calendar draws Monday of the first week to Sunday of the last; a week either side covers it.
  const [gridYear, gridMonth] = calendarMonth.split("-").map(Number) as [number, number];
  const gridStart = new Date(Date.UTC(gridYear, gridMonth - 1, -6)).toISOString().slice(0, 10);
  const gridEnd = new Date(Date.UTC(gridYear, gridMonth, 7)).toISOString().slice(0, 10);

  const requestedYear = Number.parseInt(
    (Array.isArray(params.year) ? params.year[0] : params.year) ?? "",
    10,
  );
  const allowanceYears = [thisYear - 1, thisYear, thisYear + 1];
  const allowanceYear = allowanceYears.includes(requestedYear) ? requestedYear : thisYear;

  const [locale, result, formHolidays, calendarHolidays, transferredDays, cancelled, unreviewed] =
    await Promise.all([
      getLocale(),
      listLeaveForAdmin(
        filters,
        view === "calendar"
          ? { pageSize: CALENDAR_PAGE_SIZE, range: { from: gridStart, to: gridEnd } }
          : {},
      ),
      getPublicHolidaysInRange(`${thisYear - 1}-01-01`, `${thisYear + 1}-12-31`),
      view === "calendar" ? getPublicHolidaysInRange(gridStart, gridEnd) : Promise.resolve([]),
      listTransferredDays(),
      listCancelledAfterRegistration(),
      listMembersWithUnreviewedSchedule(),
    ]);
  const employeeIds = result.employeeOptions.map(({ id }) => id);
  const activeIds = result.employeeOptions.filter(({ active }) => active).map(({ id }) => id);
  const [schedules, tableSummaries, ...formSummaries] = await Promise.all([
    listSchedulePeriods(employeeIds),
    getAllowanceSummaries({ memberIds: employeeIds, year: allowanceYear, today: todayIso }),
    ...[thisYear, thisYear + 1].map((year) =>
      getAllowanceSummaries({ memberIds: activeIds, year, today: todayIso }),
    ),
  ]);
  const remaining: Record<string, Record<number, number | null>> = {};
  for (const summary of formSummaries.flat()) {
    (remaining[summary.memberId] ??= {})[summary.year] = summary.remainingHalfDays;
  }
  const nameById = new Map(result.employeeOptions.map((option) => [option.id, option.name]));

  return (
    <AppShell
      current="leave-admin"
      role="admin"
      profile={mapMemberToShellProfile(member)}
      user={mapMemberToShellUser(member)}
    >
      <AdminLeaveClient
        view={view}
        filters={{
          month: filters.month ?? "",
          memberIds: filters.memberIds,
          type: filters.types.length === 1 ? filters.types[0]! : "",
          hr: filters.hr,
        }}
        employeeOptions={result.employeeOptions}
        rows={result.rows.map((row) => ({
          id: row.id,
          memberId: row.memberId,
          memberName: row.memberName,
          memberEmail: row.memberEmail,
          kind: row.kind,
          dayPart: row.dayPart,
          startDate: row.startDate,
          endDate: row.endDate,
          workdays: row.workdays,
          isOwn: false,
          note: row.note,
          attachment: row.attachment,
          hrProcessedAt: row.hrProcessedAt?.toISOString() ?? null,
          hrProcessedByName: row.hrProcessedByName,
        }))}
        page={result.page}
        totalPages={result.totalPages}
        totalItems={result.totalItems}
        pendingCount={result.pendingCount}
        calendar={
          view === "calendar"
            ? {
                month: calendarMonth,
                currentMonth,
                todayIso,
                holidays: toLeaveHolidays(calendarHolidays, locale),
                workedDates: transferredDays.map(({ workedDate }) => workedDate),
              }
            : null
        }
        formHolidayDates={formHolidays.map(({ date }) => date)}
        schedules={Object.fromEntries(
          [...schedules].map(([memberId, periods]) => [
            memberId,
            periods.map(({ preset, validFrom, validTo, transferredDays }) => ({
              preset,
              validFrom,
              validTo,
              transferredDays,
            })),
          ]),
        )}
        remaining={remaining}
        allowance={{
          year: allowanceYear,
          years: allowanceYears,
          holidaysUnknown: tableSummaries.some((summary) => summary.holidaysUnknown),
          rows: tableSummaries
            .map((summary) => ({
              memberId: summary.memberId,
              memberName: nameById.get(summary.memberId) ?? "",
              allowanceHalfDays: summary.allowanceHalfDays,
              note: summary.note,
              usedHalfDays: summary.usedHalfDays,
              plannedHalfDays: summary.plannedHalfDays,
              remainingHalfDays: summary.remainingHalfDays,
              statementMonth: summary.statement?.asOfMonth.slice(0, 7) ?? null,
            }))
            .sort((left, right) => left.memberName.localeCompare(right.memberName, locale)),
        }}
        cancelled={cancelled.map((row) => ({ ...row, deletedAt: row.deletedAt.toISOString() }))}
        unreviewedSchedules={unreviewed.map(({ name }) => name)}
      />
    </AppShell>
  );
}
