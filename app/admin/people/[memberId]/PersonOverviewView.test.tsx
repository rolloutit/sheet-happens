import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import hu from "@/messages/hu.json";
import type { PersonOverview } from "@/src/server/users/person-overview";
import PersonNotFound from "./not-found";
import { PersonOverviewView } from "./PersonOverviewView";

const month = (value: string, trackedMinutes: number, declaredMinutes = 0) => ({
  month: value,
  trackedMinutes,
  declaredMinutes,
  projects: trackedMinutes
    ? [{ projectId: "p1", name: "Atlas Platform", minutes: trackedMinutes }]
    : [],
});

const base = {
  person: {
    ...{ id: "m1", name: "Kovács Dóra", email: "dora@example.com", profile: "", currency: "HUF" },
    ...{ firstName: "Dóra", lastName: "Kovács", displayName: "Kovács Dóra", state: "active" },
    ...{ profileValue: "EMPLOYEE", roleValue: "MEMBER", defaultCurrencyCode: "HUF" },
    ...{ timezone: "Europe/Budapest", locale: "hu-HU", defaultTrackingMode: "TRACKED" },
    ...{ weeklyTargetMinutes: null, anonymized: false },
  },
  schedule: { preset: "FULL_40", validFrom: "2026-01-01" },
  attention: [],
  projects: [
    {
      ...{ assignmentId: "a1", projectId: "p1", name: "Atlas Platform", colorToken: "teal" },
      ...{ isInternal: false, projectArchived: false, state: "current" },
      ...{ validFrom: "2026-01-01", validTo: null },
    },
    {
      ...{ assignmentId: "a2", projectId: "p2", name: "Orion", colorToken: "rose" },
      ...{ isInternal: true, projectArchived: true, state: "ended" },
      ...{ validFrom: "2025-01-01", validTo: "2025-06-30" },
    },
  ],
  months: [month("2027-03-01", 600), month("2027-02-01", 9000, 120)],
  pay: {
    current: { hourlyRate: "9500", currencyCode: "HUF", validFrom: "2026-01-01", validTo: null },
    next: null,
    projects: [],
  },
  payslips: { months: [{ id: "ps1", month: "2027-02-01" }], total: 14 },
  timesheets: null,
  leave: {
    allowance: {
      ...{ memberId: "m1", year: 2027, note: null, holidaysUnknown: false, statement: null },
      ...{ allowanceHalfDays: 50, usedHalfDays: 5, plannedHalfDays: 2, remainingHalfDays: 43 },
    },
    upcoming: [],
    past: [
      {
        ...{ id: "l1", kind: "sick", dayPart: "FULL", workdays: 2, noteMissing: true },
        note: "Influenza, otthon",
        ...{ startDate: "2027-02-01", endDate: "2027-02-02" },
      },
    ],
  },
} satisfies PersonOverview;

const contractor: PersonOverview = {
  ...base,
  person: { ...base.person, profileValue: "CONTRACTOR" },
  schedule: null,
  leave: null,
  payslips: null,
  pay: {
    current: null,
    next: null,
    projects: [
      {
        ...{ assignmentId: "a1", name: "Atlas Platform" },
        current: { hourlyRate: "50", currencyCode: "EUR", validFrom: "2026-01-01", validTo: null },
        next: { hourlyRate: "55", currencyCode: "EUR", validFrom: "2027-04-01", validTo: null },
      },
    ],
  },
  timesheets: {
    rows: [
      {
        ...{ id: "ts1", periodStart: "2027-02-01", status: "INVOICED", totalMinutes: 9000 },
        ...{ totalAmount: "7500.00", currencyCode: "EUR" },
        invoice: { number: "B-12", status: "UPLOADED" },
      },
    ],
    total: 9,
  },
  attention: [
    { kind: "timesheet", timesheetId: "ts1", month: "2027-02-01", step: "invoice" },
    { kind: "orders", count: 2 },
  ],
};

function show(overview: PersonOverview, locale: "en" | "hu" = "en") {
  // A missing message would only be logged otherwise.
  const onError = vi.fn();
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : hu}
      timeZone="Europe/Budapest"
      onError={onError}
    >
      <PersonOverviewView overview={overview} durationFormat="DECIMAL_HOURS" />
    </NextIntlClientProvider>,
  );
  expect(onError).not.toHaveBeenCalled();
}
const region = (name: string) => within(screen.getByRole("region", { name }));
const regions = () =>
  screen.getAllByRole("region").map((element) => {
    const id = element.getAttribute("aria-labelledby");
    return id ? document.getElementById(id)!.textContent : element.getAttribute("aria-label");
  });

describe("PersonOverviewView", () => {
  it("shows an employee under one heading, in named regions", () => {
    show(base);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Kovács Dóra");
    expect(regions()).toEqual([
      ...["Needs attention", "Hours", "Projects", "Internal rate", "Payslips", "Leave"],
    ]);
    expect(
      region("Needs attention").getByText("The checks on this page found nothing to do."),
    ).toBeVisible();
    expect(region("Hours").getByText("152 h")).toBeVisible();
    expect(region("Hours").getByText("Of this, declared: 2 h")).toBeVisible();
    expect(region("Projects").getByText("Archived project")).toBeVisible();
    expect(region("Leave").getByText("21.5 days")).toBeVisible();
    expect(region("Leave").getByText("Sick note missing")).toBeVisible();
    expect(region("Leave").getByText("Influenza, otthon")).toBeVisible();
  });

  it("leads on to the pages where things are done, and holds no control of its own", () => {
    show(base);
    const href = (name: string) => screen.getByRole("link", { name }).getAttribute("href");
    expect(href("Edit details")).toBe("/admin/people?member=m1");
    expect(href("Back to people")).toBe("/admin/people");
    expect(href("Open rates")).toBe("/admin/rates?member=m1");
    expect(href("All leave")).toBe("/admin/leave?member=m1&hr=all");
    expect(href("February 2027 report")).toBe(
      "/admin/reports?period=month&anchor=2027-02-01&member=m1",
    );
    expect(href("All payslips (14)")).toBe("/admin/payslips?employeeMemberId=m1");
    expect(href("February 2027")).toBe("/admin/payslips?employeeMemberId=m1&month=2027-02");
    expect(href("Orion")).toBe("/admin/projects?project=p2");

    for (const role of ["button", "textbox", "combobox", "checkbox"]) {
      expect(screen.queryAllByRole(role), role).toEqual([]);
    }
    // Opening a file is written to the audit log.
    for (const link of screen.getAllByRole("link")) {
      expect(link.getAttribute("href")).not.toMatch(/^\/api\//);
    }
    const names = screen.getAllByRole("link").map((link) => link.textContent);
    expect(new Set(names).size).toBe(names.length);
  });

  it("shows a contractor's stored amounts, own rates and what to do next", () => {
    show(contractor);
    expect(regions()).toEqual([
      ...["Needs attention", "Hours", "Projects", "Internal rate", "Timesheets and invoices"],
    ]);
    const timesheets = region("Timesheets and invoices");
    expect(timesheets.getByText("150.00 h · EUR 7,500.00")).toBeVisible();
    expect(timesheets.getByText("Invoice B-12: Uploaded")).toBeVisible();
    expect(region("Internal rate").getByText("Missing")).toBeVisible();
    expect(region("Internal rate").getByText("From Apr 1, 2027: 55 EUR/h")).toBeVisible();
    const attention = region("Needs attention");
    expect(
      attention.getByRole("link", { name: "The invoice for February 2027 is waiting for review" }),
    ).toHaveAttribute("href", "/admin/timesheets/ts1");
    expect(attention.getByRole("link", { name: /^2 orders are missing/ })).toBeVisible();
  });

  it.each([
    [
      "en",
      "Archived person",
      "Archived on Mar 5, 2027",
      "Restore from the list of archived people",
    ],
    [
      "hu",
      "Archivált ember",
      "Archiválva: 2027. márc. 5.",
      "Visszaállítás az archivált emberek listájából",
    ],
  ] as const)("says on top in %s that somebody is archived", (locale, title, since, restore) => {
    show(
      { ...base, person: { ...base.person, state: "locked", archivedOn: "2027-03-05" } },
      locale,
    );
    expect(regions()[0]).toBe(title);
    expect(region(title).getByText(since)).toBeVisible();
    expect(region(title).getByRole("link", { name: restore })).toHaveAttribute(
      "href",
      "/admin/people?state=locked",
    );
    // Nothing leads to a page that does not know them, and nothing says that all is in order.
    const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs.filter((href) => /people\?member=|admin\/(rates|leave)/.test(href!))).toEqual([]);
    expect(regions()).not.toContain(locale === "en" ? "Needs attention" : "Teendők");
  });

  it.each(["en", "hu"] as const)("has every text in %s", (locale) => {
    show(
      {
        ...contractor,
        leave: { ...base.leave, allowance: { ...base.leave.allowance, holidaysUnknown: true } },
        payslips: { months: [], total: 0 },
        person: {
          ...contractor.person,
          scheduledProfileValue: "EMPLOYEE",
          scheduledProfileValidFrom: "2027-04-01",
        },
        attention: [
          ...(["approve", "invoice", "pay"] as const).map((step, index) => ({
            ...{ kind: "timesheet" as const, timesheetId: step, step },
            month: `2027-0${index + 1}-01`,
          })),
          { kind: "timesheet-missing", month: "2027-02-01" },
          { kind: "payslip-missing", month: "2027-02-01" },
          {
            ...{ kind: "week-missing", weekStart: "2027-03-01", weekEnd: "2027-03-07" },
            projectNames: ["Atlas", "Orion"],
          },
          { kind: "sick-note-missing", count: 1 },
          { kind: "leave-pending", count: 2 },
          { kind: "allowance-unset", year: 2027 },
          { kind: "schedule-review" },
          { kind: "rate-missing" },
          { kind: "orders", count: 1 },
          ...(["missing", "draft", "unsigned", "differs"] as const).map((problem) => ({
            ...{ kind: "amendment" as const, effectiveFrom: "2027-04-01", problem },
          })),
        ],
      },
      locale,
    );
    const attention = region(locale === "en" ? "Needs attention" : "Teendők");
    expect(attention.getAllByRole("listitem")).toHaveLength(16);
    expect(
      attention.getByRole("link", {
        name:
          locale === "en"
            ? "New base salary from Apr 1, 2027: no contract amendment is uploaded"
            : "2027. ápr. 1. naptól új alapbér: nincs feltöltött szerződésmódosítás",
      }),
    ).toHaveAttribute("href", "/admin/rates?tab=salaries");
  });
});

it("says the same of everybody who is not there", () => {
  render(
    <NextIntlClientProvider locale="hu" messages={hu}>
      <PersonNotFound />
    </NextIntlClientProvider>,
  );
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Nincs ilyen személy");
  expect(screen.getByRole("link")).toHaveAttribute("href", "/admin/people");
});
