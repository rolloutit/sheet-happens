import ExcelJS from "exceljs";

import type { AttendanceCell, AttendanceMonth } from "./attendance-month";
import { memberName } from "./attendance-month";

/**
 * Writes the attendance record as an xlsx workbook, one sheet per month, in the layout of the
 * hand-kept sheet it replaces: three columns per employee (start, end, hours), the holiday rows in
 * red, the signature row and the totals underneath.
 *
 * Times are fractions of a day with an `hh:mm` format, never `Date` values, which exceljs shifts by
 * the server's UTC offset. Every text cell is a plain string, so a name such as `=1+1` is never
 * read as a formula.
 */

export type AttendanceXlsxLabels = {
  locale: string;
  title: string;
  employer: string;
  workplace: string;
  workTime: string;
  workTimeShort: string;
  date: string;
  day: string;
  start: string;
  end: string;
  hours: string;
  signature: string;
  totalHours: string;
  vacationDays: string;
  sickDays: string;
  vacation: string;
  sick: string;
  halfVacation: string;
  halfSick: string;
  legendHoliday: string;
  legendHalfDay: string;
};

const FIRST_DATA_ROW = 7;
const FIRST_MEMBER_COLUMN = 3;
const HOLIDAY_FILL = "FFDE3C2B";
const WEEKEND_FILL = "FFE7E6E6";
const HALF_DAY_FILL = "FFFFF2CC";
const TIME_FORMAT = "hh:mm";
const HOURS_FORMAT = "0.00";
const DAYS_FORMAT = "0.0";

/** Days since 1899-12-30, the spreadsheet epoch, for a `YYYY-MM-DD` date. */
export function excelDateSerial(date: string) {
  return (Date.parse(`${date}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;
}

export async function writeAttendanceWorkbook(input: {
  months: readonly AttendanceMonth[];
  labels: AttendanceXlsxLabels;
}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Sheet Happens";

  for (const month of input.months) {
    writeMonthSheet(workbook, month, input.labels);
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export function attendanceSheetName(year: number, month: number, locale: string) {
  const name = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, 1)),
  );
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

export function attendanceFilename(year: number, months: readonly number[]) {
  return months.length === 1
    ? `munkaido-nyilvantartas-${year}-${String(months[0]).padStart(2, "0")}.xlsx`
    : `munkaido-nyilvantartas-${year}.xlsx`;
}

function writeMonthSheet(
  workbook: ExcelJS.Workbook,
  month: AttendanceMonth,
  labels: AttendanceXlsxLabels,
) {
  const sheet = workbook.addWorksheet(attendanceSheetName(month.year, month.month, labels.locale), {
    views: [{ state: "frozen", xSplit: 2, ySplit: FIRST_DATA_ROW - 1 }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const lastColumn = FIRST_MEMBER_COLUMN + Math.max(month.members.length, 1) * 3 - 1;
  const weekdayName = new Intl.DateTimeFormat(labels.locale, { weekday: "long", timeZone: "UTC" });
  const dateFormat = labels.locale === "hu" ? '[$-40E]mmmm d"."' : "[$-409]mmmm d";

  sheet.getColumn(1).width = 14;
  sheet.getColumn(2).width = 12;
  for (let column = FIRST_MEMBER_COLUMN; column <= lastColumn; column += 1) {
    sheet.getColumn(column).width = (column - FIRST_MEMBER_COLUMN) % 3 === 2 ? 7 : 8;
  }

  // Title row.
  text(sheet.getCell(1, 1), labels.title, { bold: true });
  text(sheet.getCell(1, 6), labels.employer);
  text(sheet.getCell(1, 13), labels.workplace);

  // Header: the year, then a three-column block per employee.
  sheet.mergeCells(3, 1, 5, 2);
  const yearCell = sheet.getCell(3, 1);
  yearCell.value = month.year;
  yearCell.font = { bold: true, size: 14 };
  yearCell.alignment = { horizontal: "center", vertical: "middle" };

  month.members.forEach((member, index) => {
    const column = FIRST_MEMBER_COLUMN + index * 3;
    sheet.mergeCells(3, column, 4, column + 2);
    const nameCell = sheet.getCell(3, column);
    text(nameCell, memberName(member), { bold: true });
    nameCell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };

    sheet.mergeCells(5, column, 5, column + 1);
    text(sheet.getCell(5, column), labels.workTime);
    text(sheet.getCell(5, column + 2), labels.workTimeShort);
    text(sheet.getCell(6, column), labels.start);
    text(sheet.getCell(6, column + 1), labels.end);
    text(sheet.getCell(6, column + 2), labels.hours);
  });
  text(sheet.getCell(6, 1), labels.date, { bold: true });
  text(sheet.getCell(6, 2), labels.day, { bold: true });
  for (let row = 3; row <= 6; row += 1) {
    for (let column = 1; column <= lastColumn; column += 1) border(sheet.getCell(row, column));
  }

  // One row per date.
  month.days.forEach((day, dayIndex) => {
    const row = FIRST_DATA_ROW + dayIndex;
    const dateCell = sheet.getCell(row, 1);
    dateCell.value = excelDateSerial(day.date);
    dateCell.numFmt = dateFormat;
    text(sheet.getCell(row, 2), weekdayName.format(new Date(`${day.date}T00:00:00Z`)));

    const rowFill = day.holiday ? HOLIDAY_FILL : day.weekend ? WEEKEND_FILL : null;
    if (rowFill) {
      fill(dateCell, rowFill);
      fill(sheet.getCell(row, 2), rowFill);
    }

    month.members.forEach((member, memberIndex) => {
      const column = FIRST_MEMBER_COLUMN + memberIndex * 3;
      writeCell(sheet, row, column, member.cells[dayIndex]!, labels);
      if (day.weekend) {
        for (let offset = 0; offset < 3; offset += 1) {
          fill(sheet.getCell(row, column + offset), WEEKEND_FILL);
        }
      }
    });

    for (let column = 1; column <= lastColumn; column += 1) border(sheet.getCell(row, column));
  });

  const lastDataRow = FIRST_DATA_ROW + month.days.length - 1;

  // Signature row.
  const signatureRow = lastDataRow + 1;
  sheet.mergeCells(signatureRow, 1, signatureRow, 2);
  text(sheet.getCell(signatureRow, 1), labels.signature, { bold: true });
  sheet.getRow(signatureRow).height = 30;
  month.members.forEach((_, index) => {
    const column = FIRST_MEMBER_COLUMN + index * 3;
    sheet.mergeCells(signatureRow, column, signatureRow, column + 2);
  });
  for (let column = 1; column <= lastColumn; column += 1)
    border(sheet.getCell(signatureRow, column));

  // Totals: hours as a formula with its result cached, so previews that do not recalculate still
  // show the number; leave days as plain values, since half days cannot be counted by a formula.
  const totalRow = signatureRow + 2;
  const vacationRow = totalRow + 1;
  const sickRow = totalRow + 2;
  sheet.mergeCells(totalRow, 1, totalRow, 2);
  sheet.mergeCells(vacationRow, 1, vacationRow, 2);
  sheet.mergeCells(sickRow, 1, sickRow, 2);
  text(sheet.getCell(totalRow, 1), labels.totalHours, { bold: true });
  text(sheet.getCell(vacationRow, 1), labels.vacationDays, { bold: true });
  text(sheet.getCell(sickRow, 1), labels.sickDays, { bold: true });

  month.members.forEach((member, index) => {
    const hoursColumn = FIRST_MEMBER_COLUMN + index * 3 + 2;
    const letter = sheet.getColumn(hoursColumn).letter;
    const total = sheet.getCell(totalRow, hoursColumn);
    total.value = {
      formula: `SUM(${letter}${FIRST_DATA_ROW}:${letter}${lastDataRow})`,
      result: member.totals.minutes / 60,
    };
    total.numFmt = HOURS_FORMAT;
    total.font = { bold: true };

    const vacation = sheet.getCell(vacationRow, hoursColumn);
    vacation.value = member.totals.vacationHalfDays / 2;
    vacation.numFmt = DAYS_FORMAT;
    const sick = sheet.getCell(sickRow, hoursColumn);
    sick.value = member.totals.sickHalfDays / 2;
    sick.numFmt = DAYS_FORMAT;
  });

  // Legend.
  const legendRow = sickRow + 2;
  fill(sheet.getCell(legendRow, 3), HOLIDAY_FILL);
  text(sheet.getCell(legendRow, 4), labels.legendHoliday);
  fill(sheet.getCell(legendRow + 1, 3), HALF_DAY_FILL);
  text(sheet.getCell(legendRow + 1, 4), labels.legendHalfDay);
}

function writeCell(
  sheet: ExcelJS.Worksheet,
  row: number,
  column: number,
  cell: AttendanceCell,
  labels: AttendanceXlsxLabels,
) {
  const start = sheet.getCell(row, column);
  const end = sheet.getCell(row, column + 1);
  const hours = sheet.getCell(row, column + 2);

  switch (cell.kind) {
    case "work":
      time(start, cell.start);
      time(end, cell.end);
      hoursValue(hours, cell.minutes);
      return;
    case "leave":
      text(end, cell.leave === "sick" ? labels.sick : labels.vacation);
      end.alignment = { horizontal: "center" };
      hoursValue(hours, 0);
      return;
    case "twoHalves":
      text(end, `${halfLabel(cell.morning, labels)}, ${halfLabel(cell.afternoon, labels)}`);
      end.alignment = { horizontal: "center", shrinkToFit: true };
      hoursValue(hours, 0);
      return;
    case "halfLeave":
      time(start, cell.start);
      time(end, cell.end);
      hoursValue(hours, cell.minutes);
      for (const part of [start, end, hours]) fill(part, HALF_DAY_FILL);
      hours.note = halfLabel(cell.leave, labels);
      return;
    case "none":
    case "weekend":
    case "holiday":
    case "off":
      return;
  }
}

function halfLabel(kind: "vacation" | "sick", labels: AttendanceXlsxLabels) {
  return kind === "sick" ? labels.halfSick : labels.halfVacation;
}

function text(cell: ExcelJS.Cell, value: string, font?: Partial<ExcelJS.Font>) {
  // A string value is always stored as text by exceljs; only `{ formula }` makes a formula.
  cell.value = value;
  if (font) cell.font = font;
}

function time(cell: ExcelJS.Cell, minutes: number) {
  cell.value = minutes / 1440;
  cell.numFmt = TIME_FORMAT;
}

function hoursValue(cell: ExcelJS.Cell, minutes: number) {
  cell.value = minutes / 60;
  cell.numFmt = HOURS_FORMAT;
}

function fill(cell: ExcelJS.Cell, argb: string) {
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
}

function border(cell: ExcelJS.Cell) {
  const thin = { style: "thin" as const, color: { argb: "FFBFBFBF" } };
  cell.border = { top: thin, left: thin, bottom: thin, right: thin };
}
