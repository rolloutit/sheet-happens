import { describe, expect, it } from "vitest";

import { matchQuickEntryProjects, readQuickEntry, resolveQuickEntryDay } from "./quick-entry";

/** A Wednesday. */
const TODAY = "2026-12-23";
const read = (text: string) => {
  const line = readQuickEntry(text);
  return line && [line.minutes, resolveQuickEntryDay(line.day, TODAY), line.rest];
};

describe("readQuickEntry", () => {
  it.each([
    ["2h30 atlas review", 150],
    ["2h 30m atlas review", 150],
    ["2 h 30 min atlas review", 150],
    ["2h atlas review", 120],
    ["1.5h atlas review", 90],
    ["2h 30 atlas review", 150],
    ["2h5 atlas review", 125],
    ["45m atlas review", 45],
    ["2:30 atlas review", 150],
    ["2,5 atlas review", 150],
    [".25 atlas review", 15],
    ["2 óra 30 perc atlas review", 150],
    ["2ó atlas review", 120],
    ["90 PERC atlas review", 90],
  ])("reads the time of %j", (text, minutes) => {
    expect(read(text)).toEqual([minutes, TODAY, "atlas review"]);
  });

  it.each([
    "",
    "atlas code review",
    // Searches, not lines to log.
    "8 atlas review",
    "2026 december payslip",
    "2h300 atlas",
    "2 projects",
    "12.21 atlas",
    "3 people",
    // Not a day's worth.
    "25h atlas review",
    "0h atlas review",
    "tegnap atlas review",
  ])("leaves %j to the search", (text) => {
    expect(readQuickEntry(text)).toBeNull();
  });

  it.each([
    ["tegnap 2h atlas review", "2026-12-22"],
    ["2h tegnap atlas review", "2026-12-22"],
    ["2h atlas review tegnap", "2026-12-22"],
    ["2h ma atlas review", TODAY],
    ["2h Tegnapelőtt atlas review", "2026-12-21"],
    ["2h yesterday atlas review", "2026-12-22"],
    ["2h hétfőn atlas review", "2026-12-21"],
    ["2h wednesday atlas review", TODAY],
    // The last one, not the next.
    ["2h csütörtök atlas review", "2026-12-17"],
    ["2h 12.21 atlas review", "2026-12-21"],
    ["12.21. 2h atlas review", "2026-12-21"],
    ["2h atlas review 12.21", "2026-12-21"],
    ["2h 12.24 atlas review", "2025-12-24"],
    ["2h 2026-12-01 atlas review", "2026-12-01"],
    ["2h 2026.12.01. atlas review", "2026-12-01"],
    // Said outright, so the save gets to refuse it.
    ["2h 2027-01-04 atlas review", "2027-01-04"],
    ["2h 2.30 atlas review", null],
  ])("reads the day of %j", (text, date) => {
    expect(read(text)).toEqual([120, date, "atlas review"]);
  });

  it.each([
    ["2h atlas monday standup", "atlas monday standup"],
    ["2h atlas release 1.2", "atlas release 1.2"],
    // A count, not minutes.
    ["2h 3 bugs fixed", "3 bugs fixed"],
    ["2h 12 bugs fixed", "12 bugs fixed"],
    // A day beside the time leaves the one at the end alone.
    ["2h ma atlas prepare for monday", "atlas prepare for monday"],
  ])("keeps the description of %j", (text, rest) => {
    expect(read(text)).toEqual([120, TODAY, rest]);
  });
});

describe("matchQuickEntryProjects", () => {
  const projects = ["Atlas Platform", "Atlas Support", "Árvíz Portál", "Project X"].map((name) => ({
    name,
  }));
  const match = (rest: string) =>
    matchQuickEntryProjects(rest, projects).map(({ project, description }) => [
      project.name,
      description,
    ]);

  it("gives every project the first word can mean", () => {
    expect(match("atlas code review")).toEqual([
      ["Atlas Platform", "code review"],
      ["Atlas Support", "code review"],
    ]);
  });

  it("puts the project first that more of the words name", () => {
    expect(match("atlas support call")).toEqual([
      ["Atlas Support", "call"],
      ["Atlas Platform", "support call"],
    ]);
  });

  it("ignores accents, short endings and the dash after the project", () => {
    expect(match("arviz - Terv")).toEqual([["Árvíz Portál", "Terv"]]);
    expect(match("arvizen terv")).toEqual([["Árvíz Portál", "terv"]]);
  });

  it("does not take a short word of the description for the name", () => {
    expect(match("atlas a bug")[0]).toEqual(["Atlas Platform", "a bug"]);
    expect(match("atlas at client")[0]).toEqual(["Atlas Platform", "at client"]);
    expect(match("project x bug")).toEqual([["Project X", "bug"]]);
  });

  it("leaves words to the description that only resemble the rest of a name", () => {
    const only = (rest: string, name: string) =>
      matchQuickEntryProjects(rest, [{ name }])[0]?.description;

    expect(only("nimbus app store release", "Nimbus Mobile App")).toBe("app store release");
    expect(only("nimbus mobile app release", "Nimbus Mobile App")).toBe("release");
    expect(only("atlas in progress fixes", "Atlas Integration")).toBe("in progress fixes");
    expect(only("atlas int fixes", "Atlas Integration")).toBe("fixes");
    expect(only("atlas supporting docs", "Atlas Support")).toBe("supporting docs");
  });

  it("only looks at the beginning", () => {
    expect(match("review atlas")).toEqual([]);
    expect(match("")).toEqual([]);
  });
});
