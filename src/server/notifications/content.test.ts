import { describe, expect, it } from "vitest";

import { buildNotificationContent } from "./content";

describe("notification content", () => {
  it("says an admin deleted the entry when the audit payload carries a deletedAt", () => {
    const deleted = { deletedAt: "2026-12-02T10:00:00.000Z", reason: "Not billable to Acme" };

    const en = buildNotificationContent("TIME_ENTRY_ADMIN_MODIFIED", "en", deleted);
    expect(en.title).toBe("An admin deleted your time entry");
    expect(en.body).toBe("An admin deleted one of your time entries. Reason: Not billable to Acme");
    expect(buildNotificationContent("TIME_ENTRY_ADMIN_MODIFIED", "hu", deleted).title).toBe(
      "Admin törölte az időbejegyzésedet",
    );
    // A correction has no deletedAt and keeps the "changed" wording.
    expect(
      buildNotificationContent("TIME_ENTRY_ADMIN_MODIFIED", "en", { reason: "Typo" }).title,
    ).toBe("An admin changed your time entry");
  });

  it("renders weekly missing projects in both supported locales", () => {
    const metadata = { projectNames: ["Apollo", "Internal"] };

    expect(buildNotificationContent("WEEKLY_HOURS_REMINDER", "en", metadata).body).toContain(
      "Apollo, Internal",
    );
    expect(buildNotificationContent("WEEKLY_HOURS_REMINDER", "hu", metadata).body).toContain(
      "Apollo, Internal",
    );
  });

  it("includes rejection reasons without changing the stored metadata", () => {
    const metadata = { periodStart: "2026-08-01", reason: "Incorrect total" };

    expect(buildNotificationContent("INVOICE_REJECTED", "en", metadata).body).toContain(
      "Incorrect total",
    );
    expect(metadata).toEqual({ periodStart: "2026-08-01", reason: "Incorrect total" });
  });

  it("names the month in the leave reminder subject and keeps the deadline in the body", () => {
    const hu = buildNotificationContent("LEAVE_MONTH_END_REMINDER", "hu", {
      periodStart: "2026-10-01",
    });
    const en = buildNotificationContent("LEAVE_MONTH_END_REMINDER", "en", {
      periodStart: "2026-10-01",
    });

    expect(hu.emailSubject).toContain("október");
    expect(hu.body).toContain("holnap 12:00-ig");
    expect(hu.body).toContain("szólj az adminnak");
    expect(en.emailSubject).toContain("October");
    expect(en.body).toContain("12:00 tomorrow");
    expect(en.body).toContain("let an admin know");
  });

  it("asks for the sick note in a voice that fits the stage, naming the dates and the deadline", () => {
    const base = { startDate: "2026-12-07", endDate: "2026-12-11", deadline: "2027-01-06" };
    const started = buildNotificationContent("SICK_NOTE_REMINDER", "hu", {
      ...base,
      stage: "started",
    });
    const returned = buildNotificationContent("SICK_NOTE_REMINDER", "hu", {
      ...base,
      stage: "returned",
    });
    const final = buildNotificationContent("SICK_NOTE_REMINDER", "en", { ...base, stage: "final" });

    expect(started.title).toContain("Jobbulást");
    expect(started.body).toContain("2026. dec. 7–11.");
    expect(returned.body).toContain("a határidőig (2027. jan. 6.)");
    expect(final.emailSubject).toBe("Sheet Happens: upload your sick note today");
    expect(final.body).toContain("last workday to upload it (deadline: Jan 6, 2027)");
  });

  it("asks at every stage to hear straight away if the sick note will not be in by the 6th", () => {
    const base = { startDate: "2026-12-07", endDate: "2026-12-11", deadline: "2027-01-06" };
    for (const stage of ["started", "lastDay", "returned", "daily"]) {
      expect(
        buildNotificationContent("SICK_NOTE_REMINDER", "hu", { ...base, stage }).body,
      ).toContain(
        "Ha a határidőig (2027. jan. 6.) nem kapod meg az orvosi igazolást, kérlek, azonnal jelezd nekünk",
      );
      expect(
        buildNotificationContent("SICK_NOTE_REMINDER", "en", { ...base, stage }).body,
      ).toContain(
        "If you will not have the sick note by the deadline (Jan 6, 2027), please tell us straight away",
      );
    }
    expect(
      buildNotificationContent("SICK_NOTE_REMINDER", "hu", { ...base, stage: "final" }).body,
    ).toContain("azonnal jelezd nekünk");
  });

  it("names the kind and the days of a leave an admin recorded", () => {
    const sick = { type: "SICK", startDate: "2026-09-14", endDate: "2026-09-16", dayPart: "FULL" };
    const half = {
      type: "VACATION",
      startDate: "2026-09-14",
      endDate: "2026-09-14",
      dayPart: "MORNING",
    };

    const en = buildNotificationContent("LEAVE_RECORDED_BY_ADMIN", "en", sick);
    expect(en.title).toBe("An admin recorded leave for you");
    expect(en.body).toBe("An admin recorded your time off: sick leave, Sep 14 – 16, 2026.");
    expect(buildNotificationContent("LEAVE_RECORDED_BY_ADMIN", "hu", sick).body).toContain(
      "betegszabadság, 2026. szept. 14–16.",
    );
    expect(buildNotificationContent("LEAVE_RECORDED_BY_ADMIN", "hu", half).body).toContain(
      "szabadság, 2026. szept. 14. (délelőtt)",
    );
  });
});

describe("weekly lock notification content", () => {
  const hours = {
    weekStart: "2027-01-04",
    weekEnd: "2027-01-10",
    projects: [
      { name: "Acme", minutes: 750 },
      { name: "Globex", minutes: 0 },
    ],
    totalMinutes: 750,
  };

  it("lists the week's hours per project and the deadline on the Monday reminder", () => {
    const content = buildNotificationContent("WEEKLY_HOURS_REMINDER", "en", {
      ...hours,
      kind: "monday",
      closesAt: "2027-01-11T23:00:00.000Z",
    });
    expect(content.title).toBe("Last week closes tonight");
    expect(content.body).toContain("• Acme: 12.5 h");
    expect(content.body).toContain("• Globex: 0 h");
    expect(content.body).toContain("Total: 12.5 h");
    expect(content.body).toContain("12 Jan 2027, 00:00 CET");
  });

  it("keeps the old wording for the old reminder", () => {
    expect(
      buildNotificationContent("WEEKLY_HOURS_REMINDER", "hu", { projectNames: ["Acme"] }).body,
    ).toBe("Még nincs rögzített időd erre a hétre: Acme.");
  });

  it("names who reopened whose time, which dates, until when and why", () => {
    const content = buildNotificationContent("TIME_REOPENED", "hu", {
      memberName: "Kiss Anna",
      openedByName: "Nagy Péter",
      fromDate: "2027-01-04",
      toDate: "2027-01-10",
      closesAt: "2027-01-13T09:00:00.000Z",
      reason: "Órakorrekció céljából",
      source: "ADMIN",
    });
    expect(content.body).toContain("Nagy Péter visszanyitotta Kiss Anna időrögzítését");
    expect(content.body).toContain("Indok: Órakorrekció céljából");
  });

  it("puts the support address in the Tuesday summary", () => {
    const content = buildNotificationContent("WEEK_CLOSED_SUMMARY", "en", {
      ...hours,
      supportEmail: "hello@rolloutit.net",
    });
    expect(content.body).toContain("hello@rolloutit.net");
    expect(content.body).toContain("Total: 12.5 h");
  });

  it("tells an admin the closed week still takes their changes", () => {
    const exempt = { ...hours, lockExempt: true, closesAt: "2027-01-11T23:00:00.000Z" };
    for (const [type, kind] of [
      ["WEEKLY_HOURS_REMINDER", "friday"],
      ["WEEKLY_HOURS_REMINDER", "monday"],
      ["WEEK_CLOSED_SUMMARY", undefined],
    ] as const) {
      const metadata = { ...exempt, kind, supportEmail: "hello@rolloutit.net" };
      const hu = buildNotificationContent(type, "hu", metadata).body;
      const en = buildNotificationContent(type, "en", metadata).body;
      expect(hu).toContain("adminként");
      expect(en).toMatch(/admin/);
      expect(hu).not.toContain("csak admin nyithatja");
      expect(en).not.toContain("only an admin can reopen");
      expect(en).not.toContain("hello@rolloutit.net");
    }
  });

  it("lists every member with an empty project in the admin digest", () => {
    const content = buildNotificationContent("CLOSED_WEEK_MISSING_DIGEST", "en", {
      weekStart: "2027-01-04",
      weekEnd: "2027-01-10",
      rows: [{ memberName: "Kiss Anna", projectNames: ["Acme", "Globex"] }],
    });
    expect(content.body).toContain("• Kiss Anna: Acme, Globex");
  });

  it("tells the admin how long each inactive member has been gone", () => {
    const metadata = {
      total: 3,
      rows: [
        {
          memberName: "Kiss Anna",
          lastEntryDate: "2025-11-14",
          projectName: "Acme Portál",
          addedOn: "2024-01-02",
          months: 13,
          openSchedule: true,
          openTimesheets: false,
        },
        { memberName: "Tóth Éva", lastEntryDate: null, addedOn: "2025-10-02", months: 15 },
      ],
    };
    const hu = buildNotificationContent("INACTIVE_MEMBERS_DIGEST", "hu", metadata);
    expect(hu.title).toBe("3 inaktív tag vár döntésre");
    expect(hu.body).toContain("Kiss Anna: utolsó óra");
    expect(hu.body).toContain("(13 hónapja), projekt: Acme Portál, nyitott munkarend");
    expect(hu.body).toContain("Tóth Éva: soha nem rögzített órát");
    expect(hu.body).toContain("…és még 1 tag.");

    const en = buildNotificationContent("INACTIVE_MEMBERS_DIGEST", "en", { ...metadata, total: 1 });
    expect(en.title).toBe("1 inactive member needs a decision");
    expect(en.body).toContain("(13 months ago), project: Acme Portál, open work schedule");
  });

  it("titles the inactive digest by the groups it holds and gives each its own block", () => {
    const content = (locale: "hu" | "en", inactive: number, due: number) =>
      buildNotificationContent("INACTIVE_MEMBERS_DIGEST", locale, {
        total: inactive,
        rows: inactive
          ? [{ memberName: "Nagy Béla", lastEntryDate: "2033-11-14", months: 13 }]
          : [],
        anonymizable: {
          total: due,
          rows: due
            ? [
                {
                  memberName: "Kiss Anna",
                  lastRecordDate: "2026-03-14",
                  archivedOn: "2027-05-10",
                  retentionEndsOn: "2034-12-31",
                },
              ]
            : [],
        },
      });

    expect(content("hu", 2, 0).title).toBe("2 inaktív tag vár döntésre");
    expect(content("hu", 0, 3).title).toBe("3 archivált tag anonimizálható");
    expect(content("hu", 2, 3).title).toBe("2 inaktív és 3 archivált tag vár döntésre");
    expect(content("en", 0, 1).title).toBe("1 archived member can be anonymized");
    expect(content("en", 0, 2).title).toBe("2 archived members can be anonymized");
    expect(content("en", 1, 1).title).toBe("1 inactive and 1 archived member need a decision");
    expect(content("en", 1, 1).emailSubject).toContain("1 inactive and 1 archived member");

    const both = content("en", 1, 3).body;
    expect(both).toContain("Nagy Béla: last hours");
    expect(both).toMatch(/Kiss Anna: last record .*2026.*, kept until .*2034/);
    expect(both).toContain("…and 2 more.");
    expect(content("en", 0, 1).body).not.toContain("logged no hours");
    expect(content("en", 1, 0).body).not.toContain("retention period");
    expect(
      buildNotificationContent("INACTIVE_MEMBERS_DIGEST", "en", {
        anonymizable: {
          rows: [
            { memberName: "Tóth Éva", archivedOn: "2026-05-10", retentionEndsOn: "2034-12-31" },
          ],
        },
      }).body,
    ).toContain("Tóth Éva: no records, archived");
  });
});
