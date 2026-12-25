import { describe, expect, it } from "vitest";

import { rankMatches, scoreMatch, toSearchWords } from "./search-match";

const payslips = { label: "Bérjegyzékek", keywords: ["payslips", "fizetési papír"] };
const newProject = { label: "Új projekt", keywords: ["new project", "projekt létrehozása"] };

describe("toSearchWords", () => {
  it("folds accents and splits on punctuation", () => {
    expect(toSearchWords("Beállítások: API-tokenek")).toEqual(["beallitasok", "api", "tokenek"]);
  });
});

describe("scoreMatch", () => {
  it("ignores case and accents in both directions", () => {
    expect(scoreMatch(payslips, "BERJEGY")).toBeGreaterThan(0);
    expect(scoreMatch({ label: "Kovacs" }, "kovács")).toBeGreaterThan(0);
  });

  it("needs every word, in any order", () => {
    expect(scoreMatch(newProject, "projekt új")).toBeGreaterThan(0);
    expect(scoreMatch(newProject, "projekt atlas")).toBe(0);
  });

  it("finds an item by its other-language name", () => {
    expect(scoreMatch(payslips, "payslip")).toBeGreaterThan(0);
  });

  it("tells namesakes apart by their description", () => {
    expect(scoreMatch({ ...payslips, description: "Admin" }, "bérjegyzék admin")).toBeGreaterThan(
      0,
    );
    expect(scoreMatch(payslips, "bérjegyzék admin")).toBe(0);
  });

  it("tolerates a short Hungarian ending", () => {
    expect(scoreMatch(newProject, "projektet")).toBeGreaterThan(0);
    expect(scoreMatch({ label: "Bérjegyzék" }, "bérjegyzéke")).toBeGreaterThan(0);
    expect(scoreMatch({ label: "November" }, "novemberi")).toBeGreaterThan(0);
  });

  it("does not stretch the ending rule to long tails or short words", () => {
    expect(scoreMatch({ label: "Projekt" }, "projektmenedzser")).toBe(0);
    expect(scoreMatch({ label: "Új" }, "újra")).toBe(0);
  });

  it("finds the second half of a compound, but not one or two stray letters", () => {
    expect(scoreMatch(payslips, "jegyzék")).toBeGreaterThan(0);
    expect(scoreMatch(payslips, "gy")).toBe(0);
  });

  it("does not match scattered characters", () => {
    expect(scoreMatch(payslips, "bjk")).toBe(0);
  });

  it("matches nothing for a query without letters or digits", () => {
    expect(scoreMatch(payslips, " ?! ")).toBe(0);
  });
});

describe("rankMatches", () => {
  it("puts an exact name first, then label hits, then keyword hits", () => {
    const items = [
      { label: "Dashboard", keywords: ["report"] },
      { label: "Monthly report" },
      { label: "Report templates" },
      { label: "Report" },
    ];

    expect(rankMatches(items, "report").map((item) => item.label)).toEqual([
      "Report",
      "Report templates",
      "Monthly report",
      "Dashboard",
    ]);
  });

  it("keeps the given order between equals", () => {
    const items = [{ label: "Leave B" }, { label: "Leave A" }];
    expect(rankMatches(items, "leave")).toEqual(items);
  });
});
