import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import { buildAttendanceMonth, type AttendanceLeaveInput } from "./attendance-month";
import {
  attendanceFilename,
  attendanceSheetName,
  excelDateSerial,
  writeAttendanceWorkbook,
  type AttendanceXlsxLabels,
} from "./attendance-xlsx";

const labels: AttendanceXlsxLabels = {
  locale: "hu",
  title: "MUNKAIDŐ NYILVÁNTARTÁS",
  employer: "Foglalkoztató neve: Runios IT Kft.",
  workplace: "Munkavégzés helye: Remote / Székesfehérvár",
  workTime: "Munkaidő",
  workTimeShort: "M. idő",
  date: "Dátum",
  day: "Napok",
  start: "Kezd.",
  end: "Vége",
  hours: "óra",
  signature: "Dolgozó aláírása",
  totalHours: "Összesen (óra)",
  vacationDays: "Szabadság (nap)",
  sickDays: "Betegszabadság (nap)",
  vacation: "Szabadság",
  sick: "Betegszabadság",
  halfVacation: "½ szabadság",
  halfSick: "½ betegszabadság",
  legendHoliday: "Munkaszüneti nap",
  legendHalfDay: "Fél nap szabadság vagy betegszabadság",
};

function january(leaves: AttendanceLeaveInput[] = [], lastName = "Szabó") {
  return buildAttendanceMonth({
    year: 2027,
    month: 1,
    members: [
      { id: "m1", firstName: "Kitti", lastName },
      { id: "m2", firstName: "Tamás", lastName: "Kónya" },
    ],
    schedules: new Map([
      ["m1", [{ preset: "FULL_40", validFrom: "2020-01-01", validTo: null }]],
      ["m2", [{ preset: "PART_30", validFrom: "2020-01-01", validTo: null }]],
    ]),
    holidays: new Set(["2027-01-01"]),
    leaves,
  });
}

/**
 * exceljs reads a number with a date or time format back as a `Date`; the file holds the number.
 * This turns it back into the stored serial.
 */
function serial(cell: ExcelJS.Cell) {
  const value = cell.value;
  return value instanceof Date ? (value.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000 : value;
}

async function open(buffer: Buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as never);
  return workbook;
}

describe("writeAttendanceWorkbook", () => {
  it("writes one sheet per month with the header blocks of each employee", async () => {
    const workbook = await open(await writeAttendanceWorkbook({ months: [january()], labels }));
    const sheet = workbook.getWorksheet("Január")!;

    expect(workbook.worksheets.map((worksheet) => worksheet.name)).toEqual(["Január"]);
    expect(sheet.getCell("A1").value).toBe("MUNKAIDŐ NYILVÁNTARTÁS");
    expect(sheet.getCell("A3").value).toBe(2027);
    // Hungarian order: Kónya before Szabó.
    expect(sheet.getCell("C3").value).toBe("Kónya Tamás");
    expect(sheet.getCell("F3").value).toBe("Szabó Kitti");
    expect(sheet.getCell("C6").value).toBe("Kezd.");
    expect(sheet.getCell("E6").value).toBe("óra");
  });

  it("writes dates as serials and times as day fractions with an hh:mm format", async () => {
    const sheet = (await open(await writeAttendanceWorkbook({ months: [january()], labels })))
      .worksheets[0]!;

    // Row 7 is 1 January (holiday, red); row 10 is Monday 4 January.
    expect(serial(sheet.getCell("A7"))).toBeCloseTo(excelDateSerial("2027-01-01"), 9);
    expect(sheet.getCell("B7").value).toBe("péntek");
    expect((sheet.getCell("A7").fill as ExcelJS.FillPattern).fgColor?.argb).toBe("FFDE3C2B");
    expect(sheet.getCell("F7").value).toBeNull();

    expect(serial(sheet.getCell("F10"))).toBeCloseTo(9 / 24, 9);
    expect(sheet.getCell("F10").numFmt).toBe("hh:mm");
    expect(serial(sheet.getCell("G10"))).toBeCloseTo(17 / 24, 9);
    expect(sheet.getCell("H10").value).toBe(8);
    // A 30-hour week: Thursday 9–15, Friday empty.
    expect(serial(sheet.getCell("D13"))).toBeCloseTo(15 / 24, 9);
    expect(sheet.getCell("E13").value).toBe(6);
    expect(sheet.getCell("C14").value).toBeNull();
  });

  it("labels leave, marks half days and totals hours and leave days", async () => {
    const sheet = (
      await open(
        await writeAttendanceWorkbook({
          months: [
            january([
              {
                memberId: "m1",
                type: "VACATION",
                startDate: "2027-01-04",
                endDate: "2027-01-04",
                dayPart: "FULL",
              },
              {
                memberId: "m1",
                type: "SICK",
                startDate: "2027-01-05",
                endDate: "2027-01-05",
                dayPart: "MORNING",
              },
            ]),
          ],
          labels,
        }),
      )
    ).worksheets[0]!;

    expect(sheet.getCell("G10").value).toBe("Szabadság");
    expect(sheet.getCell("H10").value).toBe(0);
    expect(serial(sheet.getCell("F11"))).toBeCloseTo(13 / 24, 9);
    expect(sheet.getCell("H11").value).toBe(4);
    expect(sheet.getCell("H11").note).toBe("½ betegszabadság");

    // 31 date rows end at row 37; signature at 38; totals from 40.
    expect(sheet.getCell("A38").value).toBe("Dolgozó aláírása");
    expect(sheet.getCell("A40").value).toBe("Összesen (óra)");
    expect(sheet.getCell("H40").value).toEqual({ formula: "SUM(H7:H37)", result: 18 * 8 + 4 });
    expect(sheet.getCell("H41").value).toBe(1);
    expect(sheet.getCell("H42").value).toBe(0.5);
    expect(sheet.getCell("E40").value).toEqual({ formula: "SUM(E7:E37)", result: 4 * (3 * 8 + 6) });
  });

  it("keeps a formula-looking name as text", async () => {
    const sheet = (
      await open(await writeAttendanceWorkbook({ months: [january([], "=HYPERLINK(1)")], labels }))
    ).worksheets[0]!;

    expect(sheet.getCell("C3").value).toBe("=HYPERLINK(1) Kitti");
    expect(sheet.getCell("C3").type).toBe(ExcelJS.ValueType.String);
  });
});

describe("names", () => {
  it("names sheets and files by month", () => {
    expect(attendanceSheetName(2027, 3, "hu")).toBe("Március");
    expect(attendanceSheetName(2027, 3, "en")).toBe("March");
    expect(attendanceFilename(2027, [1])).toBe("munkaido-nyilvantartas-2027-01.xlsx");
    expect(attendanceFilename(2027, [1, 2])).toBe("munkaido-nyilvantartas-2027.xlsx");
  });
});
