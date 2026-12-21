import { getTranslations } from "next-intl/server";

import type { AttendanceXlsxLabels } from "./attendance-xlsx";

/**
 * Employer and workplace printed on the record. Phase 3 of
 * docs/leave-allowance-timesheet-export.md moves them into the payroll settings; until then these
 * are the values the hand-kept sheet used.
 */
export const ATTENDANCE_EMPLOYER_NAME = "Runios IT Kft.";
export const ATTENDANCE_WORKPLACE = "Remote / Székesfehérvár";

export type AttendanceLocale = "hu" | "en";

export function parseAttendanceLocale(value: unknown): AttendanceLocale {
  return value === "en" ? "en" : "hu";
}

/** The record's own labels, in the language chosen for the document, not the interface. */
export async function getAttendanceXlsxLabels(
  locale: AttendanceLocale,
): Promise<AttendanceXlsxLabels> {
  const t = await getTranslations({ locale, namespace: "Attendance.xlsx" });

  return {
    locale,
    title: t("title"),
    employer: t("employer", { name: ATTENDANCE_EMPLOYER_NAME }),
    workplace: t("workplace", { place: ATTENDANCE_WORKPLACE }),
    workTime: t("workTime"),
    workTimeShort: t("workTimeShort"),
    date: t("date"),
    day: t("day"),
    start: t("start"),
    end: t("end"),
    hours: t("hours"),
    signature: t("signature"),
    totalHours: t("totalHours"),
    vacationDays: t("vacationDays"),
    sickDays: t("sickDays"),
    vacation: t("vacation"),
    sick: t("sick"),
    halfVacation: t("halfVacation"),
    halfSick: t("halfSick"),
    legendHoliday: t("legendHoliday"),
    legendHalfDay: t("legendHalfDay"),
  };
}
