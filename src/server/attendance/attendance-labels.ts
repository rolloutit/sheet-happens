import { getTranslations } from "next-intl/server";

import type { AttendanceXlsxLabels } from "./attendance-xlsx";

export type AttendanceLocale = "hu" | "en";

export function parseAttendanceLocale(value: unknown): AttendanceLocale {
  return value === "en" ? "en" : "hu";
}

/** The record's own labels, in the language chosen for the document, not the interface. */
export async function getAttendanceXlsxLabels(
  locale: AttendanceLocale,
  employer: { employerName: string; workplace: string },
): Promise<AttendanceXlsxLabels> {
  const t = await getTranslations({ locale, namespace: "Attendance.xlsx" });

  return {
    locale,
    title: t("title"),
    employer: t("employer", { name: employer.employerName }),
    workplace: t("workplace", { place: employer.workplace }),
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
