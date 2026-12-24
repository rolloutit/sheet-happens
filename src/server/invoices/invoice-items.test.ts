import { describe, expect, it } from "vitest";

import { UNSURE_NUMBER } from "@/src/server/search/files/ocr";

import { checkInvoiceItems, type InvoicedHours } from "./invoice-items";
import { NEXT_READING, plainLetters } from "./invoice-text";

const line = (projectId: string, hours: number, hourlyRate: string): InvoicedHours => ({
  projectId,
  minutes: Math.round(hours * 60),
  hourlyRate,
});

const items = (text: string, lines: InvoicedHours[], amount: string, currencyCode = "EUR") =>
  checkInvoiceItems(plainLetters(text), {
    buyer: { name: "Példa Informatikai Kft." },
    seller: { name: "Test Software Ltd" },
    amount,
    currencyCode,
    totalMinutes: lines.reduce((sum, { minutes }) => sum + minutes, 0) || null,
    hours: lines,
  });

const one = (text: string) => items(text, [line("a", 100, "30")], "3000");
const good = { service: "found", hours: "found", hourlyRate: "found", isLumpSum: false };

describe("checkInvoiceItems", () => {
  it.each([
    ["Hungarian", "Szoftverfejlesztés 100 óra 30 EUR 3 000 EUR"],
    ["English", "Software development 100 hrs $30.00 $3,000.00"],
    ["no unit", "Software development 100 EUR 30.00 EUR 3,000.00"],
    ["the rate first", "Web development EUR 30.00 x 100 = EUR 3,000.00"],
    ["German", "Softwareentwicklung 100,00 Std. à 30,00 € 3.000,00 €"],
    ["French", "Développement logiciel 100 heures 30,00 € 3 000,00 €"],
    ["Spanish", "Desarrollo de software 100 horas 30,00 € 3.000,00 €"],
    ["Italian", "Sviluppo software 100 ore 30,00 € 3.000,00 €"],
    ["Dutch", "Softwareontwikkeling 100 uur € 30,00 € 3.000,00"],
    ["Polish", "Usługi programistyczne 100 godz. 30,00 3 000,00 EUR"],
    ["Czech", "Vývoj softwaru 100 hod 30,00 3 000,00 EUR"],
    ["Croatian", "Razvoj softvera 100 sati 30,00 3.000,00 EUR"],
    ["Serbian", "Развој софтвера 100 сати 30,00 3.000,00 EUR"],
    ["Romanian", "Dezvoltare software HOURS\n(ORE)  100,00  30,00  3.000,00 EUR"],
    ["Ukrainian", "Розробка програмного забезпечення 100 годин 30,00 3 000,00 EUR"],
    ["Turkish", "Yazılım geliştirme 100 saat 30,00 3.000,00 EUR"],
  ])("finds the service, the hours and the rate: %s", (_language, text) => {
    expect(one(text)).toEqual(good);
  });

  it.each([
    "Szoftverfejlesztés 1 db 3 000 EUR",
    "Software development 1 EUR 3,000.00 EUR 3,000.00",
    "Consultancy services  1  3.000,00 EUR  3.000,00 EUR",
    "Softwareentwicklung 1,00 Stk. 3.000,00 €",
    "Consultancy services 1 3,000.00 EUR 3,000.00 EUR",
  ])("does not accept one unit and a total: %s", (text) => {
    expect(one(text)).toEqual({
      service: "found",
      hours: "missing",
      hourlyRate: "missing",
      isLumpSum: true,
    });
  });

  it("reads columns with only a space between them", () => {
    const check = (text: string) => items(text, [line("a", 70, "10000")], "700000", "HUF");

    expect(check("Szoftverfejlesztés 70 10 000 700 000 Ft")).toEqual(good);
    expect(check("Szoftverfejlesztés 80 10 000 700 000 Ft")).toMatchObject({
      hours: "missing",
      hourlyRate: "missing",
    });
  });

  it("tells one unit from the first digit of a number", () => {
    const check = (text: string) =>
      items(text, [line("a", 70, "10000")], "700000", "HUF").isLumpSum;

    expect(check("Szoftverfejlesztés 1 700 000 700 000 Ft")).toBe(true);
    expect(check("Szoftverfejlesztés 1 700 000 Ft")).toBe(false);
    expect(check("Szoftverfejlesztés 1.700.000 Ft")).toBe(false);
  });

  it("wants the hours of the timesheet, not any others", () => {
    expect(one("Software development 120 h x 25 EUR = 3,000.00 EUR")).toMatchObject({
      hours: "missing",
      hourlyRate: "missing",
      isLumpSum: false,
    });
    expect(one("Software development, 3,000.00 EUR, 100% done").hours).toBe("missing");
    expect(one(`Software development ${UNSURE_NUMBER} 100 h`).hours).toBe("missing");
  });

  it("accepts the hours by project, but only all of them", () => {
    const lines = [line("a", 60, "30"), line("b", 40, "30")];
    const check = (text: string) => items(text, lines, "3000").hours;

    expect(check("Alpha 60 h\nBeta 40 h")).toBe("found");
    expect(check("Development 100 h")).toBe("found");
    expect(check("Alpha 60 h\nBeta 30 h")).toBe("missing");

    const equal = [line("a", 50, "30"), line("b", 50, "30")];
    expect(items("Alpha 50 h", equal, "3000").hours).toBe("missing");
    expect(items("Alpha 50 h\nBeta 50 h", equal, "3000").hours).toBe("found");
  });

  it("accepts whole forints for the price of a row", () => {
    const check = (text: string) =>
      items(text, [{ projectId: "a", minutes: 4220, hourlyRate: "10000" }], "703333.33", "HUF");

    expect(check("Szoftverfejlesztés 70,33 óra 10 000 703 333 Ft")).toEqual(good);
    expect(check("Szoftverfejlesztés 1 db 703 333 Ft").isLumpSum).toBe(true);
  });

  it("counts a row once when a scan was read twice", () => {
    const equal = [line("a", 50, "30"), line("b", 50, "30")];

    expect(items(["Alpha 50 h", "Alpha 50 h"].join(NEXT_READING), equal, "3000").hours).toBe(
      "missing",
    );
  });

  it("does not call wrong hours one unit", () => {
    expect(one("Development 120 h\nPage 1/1\nTotal 3,000.00 EUR").isLumpSum).toBe(false);
    expect(one("Development\nPage 1/1\nTotal 3,000.00 EUR").isLumpSum).toBe(false);
  });

  it("knows a currency by its short name", () => {
    const check = items("Timpris: 500 kr", [line("a", 10, "500")], "5000", "SEK");

    expect(check.hourlyRate).toBe("found");
  });

  it("wants every rate", () => {
    const lines = [line("a", 60, "30"), line("b", 40, "45.5")];

    expect(items("Alpha 60 h €30\nBeta 40 h €45.50", lines, "3620").hourlyRate).toBe("found");
    expect(items("Alpha 60 h €30\nBeta 40 h", lines, "3620").hourlyRate).toBe("missing");
  });

  it.each([
    [168.5, "168.5 h", true],
    [168.5, "168,50 óra", true],
    [168.5, "168:30 hours", true],
    [168.5, "168 óra 30 perc", true],
    [168.5, "168h30", true],
    [168.5, "168 h", false],
    [168.5, "168 h 30 EUR", false],
    [168, "168:30 h", false],
    [168, "168.5 h", false],
    [168, "1168 h", false],
    [168 + 1 / 6, "168.17 h", true],
    [168 + 1 / 6, "168:10 h", true],
    [1.05, "1.05 h", true],
    [1.05, "1.5 h", false],
  ])("reads %d hours in %s", (hours, text, isThere) => {
    expect(items(text, [line("a", hours, "30")], "9999").hours).toBe(isThere ? "found" : "missing");
  });

  it("does not take the name of a company for a service", () => {
    expect(one("Példa Informatikai Kft. 3 000 EUR").service).toBe("missing");
    expect(one("Példa Informatikai Korlátolt Felelősségű Társaság 3 000 EUR").service).toBe(
      "missing",
    );
    expect(one("Test Software Ltd 3 000 EUR").service).toBe("missing");
    expect(one("Services 3 000 EUR").service).toBe("missing");
  });

  it("says unknown where the timesheet has no hours", () => {
    expect(items("Software development", [], "3000")).toMatchObject({
      hours: "unknown",
      hourlyRate: "unknown",
      isLumpSum: false,
    });
  });
});
