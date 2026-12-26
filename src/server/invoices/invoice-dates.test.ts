import { describe, expect, it } from "vitest";

import { checkInvoiceDates, readInvoiceDays } from "./invoice-dates";
import { plainLetters } from "./invoice-text";

const dates = (text: string, invoiceNumber = "INV-7") =>
  checkInvoiceDates(plainLetters(text), {
    invoiceNumber,
    period: { start: "2026-10-01", end: "2026-10-31" },
  });

describe("checkInvoiceDates", () => {
  it.each([
    ["Hungarian", "Számla kelte: 2026. november 5.\nTeljesítés időpontja: 2026. október 31."],
    ["English", "Invoice date: November 5th, 2026\nDate of supply: 31/10/2026"],
    ["German", "Rechnungsdatum: 5. November 2026\nLeistungszeitraum: 01.10.2026 bis 31.10.2026"],
    ["German, same day", "Rechnungsdatum: 05.11.2026\nLeistungsdatum entspricht Rechnungsdatum"],
    ["French", "Date de facturation : 5 novembre 2026\nPériode : 01/10/2026 au 31/10/2026"],
    ["Spanish", "Fecha de emisión: 5 de noviembre de 2026\nFecha de operación: 31/10/2026"],
    ["Italian", "Data fattura: 05/11/2026\nPeriodo di competenza: ottobre 2026"],
    ["Dutch", "Factuurdatum: 05-11-2026\nPeriode: oktober 2026"],
    ["Polish", "Data wystawienia: 5 listopada 2026\nData sprzedaży: 31.10.2026"],
    ["Czech", "Datum vystavení: 5. 11. 2026\nDatum uskutečnění plnění: 31. 10. 2026"],
    ["Slovak", "Dátum vyhotovenia: 05.11.2026\nDátum dodania: 31.10.2026"],
    ["Croatian", "Datum izdavanja: 5. studenoga 2026.\nDatum isporuke: 31.10.2026."],
    ["Serbian", "Датум издавања: 05.11.2026.\nДатум промета: 31.10.2026."],
    ["Romanian", "Issue date (Data emiterii): 05.11.2026\nPerioada: 01.10.2026-31.10.2026"],
    ["Bulgarian", "Дата на издаване: 05.11.2026 г.\nДата на данъчното събитие: 31.10.2026 г."],
    ["Ukrainian", "Дата складання: 5 листопада 2026\nПеріод: жовтень 2026"],
    ["Turkish", "Fatura tarihi: 05.11.2026\nHizmet dönemi: Ekim 2026"],
    ["Vietnamese", "Ngày (date) 05 tháng (month) 11 năm (year) 2026\nOctober 2026"],
  ])("finds both dates on an invoice: %s", (_language, text) => {
    expect(dates(text)).toEqual({ issueDate: "found", performanceDate: "found" });
  });

  it("matches a row of labels with the row of their dates", () => {
    expect(dates("Kelt Teljesítés Fizetési határidő\n2026.11.05. 2026.10.31. 2026.11.13.")).toEqual(
      { issueDate: "found", performanceDate: "found" },
    );
    // The dates can come first, as on an invoice of invoice-generator.com.
    expect(dates("Nov 3, 2026\nNov 18, 2026\nUSD 500\nDate:\nDue Date:").issueDate).toBe("found");
    expect(dates("Nov 18, 2026\nUSD 500\nDate:\nDue Date:").issueDate).toBe("missing");
  });

  it.each([
    "Due date: 19.11.2026",
    "Invoice date:\nDue date: 19.11.2026",
    "Order date: 05.11.2026",
    "Invoice date:\nDue on receipt",
    "Invoice date: soon",
    "Invoice date: 45.13.2026",
  ])("does not take another date for the date of issue: %s", (text) => {
    expect(dates(text).issueDate).toBe("missing");
  });

  it("skips a term of payment that stands among the dates", () => {
    const labels = "Invoice Date\nTerms\nDue Date\nCurrency";

    expect(dates(`${labels}\nNov 01, 2026\nDue on Receipt\nNov 01, 2026`).issueDate).toBe("found");
  });

  it("takes the date after the number of the invoice", () => {
    expect(dates("Rechnung Nr. INV-7 vom 05.11.2026").issueDate).toBe("found");
    expect(dates("Rechnung Nr. 7 vom 05.11.2026", "7").issueDate).toBe("found");
    expect(dates("Rechnung Nr. 17 vom 05.11.2026", "7").issueDate).toBe("missing");
  });

  it.each(["11", "5", "11/2026", "2026"])("reads the dates of invoice %s", (number) => {
    const text = `Invoice ${number}\nInvoice date: 05/11/2026\nPeriod: 01.10.2026-31.10.2026`;

    expect(dates(text, number)).toEqual({ issueDate: "found", performanceDate: "found" });
  });

  it("does not take the number of the invoice for the month of the work", () => {
    expect(dates("Invoice 10/2026\nInvoice date: 05.11.2026", "10/2026").performanceDate).toBe(
      "missing",
    );
  });

  it("stays quick on a PDF full of dates", () => {
    const start = performance.now();
    dates("date ".repeat(20_000) + "date: 05.11.2026 ".repeat(6_000) + " ".repeat(20_000));

    expect(performance.now() - start).toBeLessThan(3_000);
  });

  it("wants the time of the work only when it is not the month of issue", () => {
    expect(dates("Invoice date: 30 October 2026").performanceDate).toBe("found");
    expect(dates("Invoice date: 3 November 2026").performanceDate).toBe("missing");
    // Two days in two countries, and only one of them is in October.
    expect(dates("Invoice date: 10/11/2026").performanceDate).toBe("missing");
  });

  it("does not take a period of payment for the time of the work", () => {
    const payment = "Payment period: 14 days, until 19.11.2026";

    expect(dates(`Invoice date: 5 November 2026\n${payment}`).performanceDate).toBe("missing");
  });

  it.each([
    ["Development, October 2026", true],
    ["Development 10/2026", true],
    ["Development 1-31 October 2026", true],
    ["Development 01.10.-31.10.2026", true],
    ["Development, September 2026", false],
    ["Development 09/2026", false],
    ["Travel 2026", false],
    ["Invoice RUN-10-2026", false],
  ])("knows the month of the work in %s", (text, isThere) => {
    expect(dates(`Invoice date: 5 November 2026\n${text}`, "RUN-10-2026").performanceDate).toBe(
      isThere ? "found" : "missing",
    );
  });
});

describe("readInvoiceDays", () => {
  const days = (text: string, uploadedOn = "2026-11-06") =>
    readInvoiceDays(text, {
      invoiceNumber: "INV-7",
      period: { start: "2026-10-01", end: "2026-10-31" },
      uploadedOn,
    });

  it("reads each day next to its label", () => {
    expect(
      days(
        "Számla kelte: 2026. november 5.\nTeljesítés: 2026.10.30.\nFizetési határidő: 2026.11.19.",
      ),
    ).toEqual({
      issuedOn: "2026-11-05",
      performedOn: "2026-10-30",
      isPerformanceSaid: true,
      dueOn: "2026-11-19",
      hasNoTerm: false,
    });
    expect(days("Kelt Teljesítés Fizetési határidő\n2026.11.05. 2026.10.31. 2026.11.13.")).toEqual({
      ...{
        issuedOn: "2026-11-05",
        performedOn: "2026-10-31",
        isPerformanceSaid: true,
        dueOn: "2026-11-13",
        hasNoTerm: false,
      },
    });
  });

  it("takes the end of the period when no single day of the work is on it", () => {
    for (const text of ["", "Perioada: 01.10.2026-31.10.2026", "Period: October 2026"]) {
      expect(days(`Invoice date: 5 November 2026\n${text}`)).toMatchObject({
        ...{ performedOn: "2026-10-31", isPerformanceSaid: false },
      });
    }
    expect(
      days("Rechnungsdatum: 05.11.2026\nLeistungsdatum entspricht Rechnungsdatum"),
    ).toMatchObject({ performedOn: "2026-11-05", isPerformanceSaid: true });
  });

  it("knows nothing of a file that could not be read", () => {
    expect(days(" ")).toEqual({
      ...{ issuedOn: null, performedOn: null, isPerformanceSaid: false },
      ...{ dueOn: null, hasNoTerm: false },
    });
  });

  it("knows which of two days it is when the other makes no sense", () => {
    // 3 November, because 11 March was long before the work.
    expect(days("Invoice date: 03/11/2026\nDue date: 18/11/2026")).toMatchObject({
      ...{ issuedOn: "2026-11-03", dueOn: "2026-11-18" },
    });
    // 10 November or 11 October.
    expect(days("Invoice date: 10/11/2026", "2026-11-12").issuedOn).toBeNull();
  });

  it.each([
    ["no label", "2026.11.05."],
    ["a day after the upload", "Invoice date: 5 December 2026"],
    ["a day before the period", "Invoice date: 5 September 2026"],
    ["two different days", "Invoice date: 3 November 2026\nText\nInvoice date: 4 November 2026"],
  ])("does not guess the day of issue from %s", (_what, text) => {
    expect(days(text).issuedOn).toBeNull();
  });

  it("does not take a day before the issue for the term of payment", () => {
    expect(days("Invoice date: 5 November 2026\nDue date: 1 November 2026").dueOn).toBeNull();
  });

  it.each([
    "Development 12.5 h 20.00 250.00 EUR",
    "Amount due: 250.00 EUR",
    "Total due\n250.00 EUR",
    "Total due (EUR) 250.00",
    "Contract of 1 July 2026\nDate of performance: 9 November 2026",
    "Balance due EUR 250.00",
    "Net 250.00 EUR",
    "Net 100 EUR, VAT 0",
    "Data emiterii: 05.11.2026\nCota TVA (0% - Taxare inversa)\nh 8.58 15.50 132.99",
  ])("knows that nothing is about when to pay in %j", (text) => {
    expect(days(`Invoice date: 5 November 2026\n${text}`)).toMatchObject({
      ...{ dueOn: null, hasNoTerm: true },
    });
  });

  it.each([
    "Due date: 1 November 2026",
    "Due date: 11/12/2026",
    "Amount due 11/12/2026",
    "Due on receipt",
    "Amount due upon receipt",
    "Please pay until 30 November 2026",
    "Balance due immediately",
    "Payable immediately",
    "Payable by the end of the month",
    "Zahlbar sofort",
    "Azonnal fizetendő",
    "Net 30",
    "Payment terms: immediately",
    "Payment within eight days of receiving the invoice",
    "To be paid in 14 calendar days",
    "Fizetési határidő: 8 nap",
    "Fizetendő 8 (nyolc) napon belül",
    "Zahlbar innerhalb von 14 Tagen",
    "Termen de plată: 30 zile",
    "Плащане до 10 дни",
  ])("does not say so when %j is on it", (text) => {
    expect(days(`Invoice date: 5 November 2026\n${text}`)).toMatchObject({
      ...{ dueOn: null, hasNoTerm: false },
    });
  });
});
