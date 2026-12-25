import { profileOn, type Employment } from "@/src/server/cost-split";
import { formatDateOnly } from "@/src/server/time-tracking/dates";

/** What has to be loaded of a member to tell when they were an employee. */
export const employmentSelect = {
  ...{ currentProfile: true, deletedAt: true },
  profilePeriods: { select: { id: true, profile: true, validFrom: true, validTo: true } },
} as const;

type EmploymentRow = {
  currentProfile: Employment["currentProfile"];
  deletedAt: Date | null;
  profilePeriods: {
    id: string;
    profile: Employment["currentProfile"];
    validFrom: Date;
    validTo: Date | null;
  }[];
};

export function employmentOf(
  row: EmploymentRow,
  { salary = [], schedules = [] }: Partial<Pick<Employment, "salary" | "schedules">>,
): Employment {
  return {
    currentProfile: row.currentProfile,
    profiles: row.profilePeriods.map((period) => ({
      ...period,
      validFrom: formatDateOnly(period.validFrom),
      validTo: period.validTo ? formatDateOnly(period.validTo) : null,
    })),
    archivedOn: row.deletedAt ? formatDateOnly(row.deletedAt) : null,
    ...{ salary, schedules },
  };
}

/** The hours of one member with what they were on that day: an employee's hours are paid by the salary. */
export const hoursOf = (
  member: Employment,
  entries: readonly {
    projectId: string;
    localDate: Date;
    _sum: { durationMinutes: number | null };
  }[],
) =>
  entries.map((entry) => ({
    projectId: entry.projectId,
    minutes: entry._sum.durationMinutes ?? 0,
    profile: profileOn(member, formatDateOnly(entry.localDate)),
  }));
