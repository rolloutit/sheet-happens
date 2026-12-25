import { describe, expect, it, vi } from "vitest";

import {
  buildReportSnapshot,
  buildReportTimeEntryWhere,
  getTimeEntryReportSnapshot,
  normalizeReportFilters,
  resolveReportLineRate,
  type ReportRatePeriodRecord,
  type ReportTimeEntryRecord,
} from "./reports";

function dateOnly(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

function rate(overrides: Partial<ReportRatePeriodRecord> = {}): ReportRatePeriodRecord {
  return {
    id: overrides.id ?? "rate-1",
    validFrom: overrides.validFrom ?? dateOnly("2026-07-01"),
    validTo: overrides.validTo ?? null,
    hourlyRate: overrides.hourlyRate ?? "100.00",
    currencyCode: overrides.currencyCode ?? "EUR",
  };
}

function entry(
  overrides: Partial<Omit<ReportTimeEntryRecord, "member" | "project" | "projectAssignment">> & {
    member?: Partial<ReportTimeEntryRecord["member"]>;
    project?: Partial<ReportTimeEntryRecord["project"]>;
    defaultRates?: ReportRatePeriodRecord[];
    overrideRates?: ReportRatePeriodRecord[];
  } = {},
): ReportTimeEntryRecord {
  const memberName = overrides.member?.displayName ?? "Contractor Example";

  return {
    id: overrides.id ?? "entry-1",
    localDate: overrides.localDate ?? dateOnly("2026-07-10"),
    durationMinutes: overrides.durationMinutes ?? 120,
    description: overrides.description ?? "Feature work",
    source: overrides.source ?? "GRID",
    billable: overrides.billable ?? true,
    timezone: overrides.timezone ?? overrides.member?.timezone ?? "Europe/Budapest",
    createdAt: overrides.createdAt ?? new Date("2026-07-10T10:00:00.000Z"),
    member: {
      id: overrides.member?.id ?? "member-1",
      email: overrides.member?.email ?? "contractor@example.com",
      firstName: overrides.member?.firstName ?? "Contractor",
      lastName: overrides.member?.lastName ?? "Example",
      displayName: memberName,
      currentProfile: overrides.member?.currentProfile ?? "CONTRACTOR",
      timezone: overrides.member?.timezone ?? "Europe/Budapest",
      defaultRatePeriods: overrides.defaultRates ?? [rate({ id: "member-rate" })],
    },
    project: {
      id: overrides.project?.id ?? "project-1",
      name: overrides.project?.name ?? "Client Portal",
      colorToken: overrides.project?.colorToken ?? "teal",
      isInternal: overrides.project?.isInternal ?? false,
    },
    projectAssignment: {
      overrideRates: overrides.overrideRates ?? [],
    },
  };
}

describe("report snapshots", () => {
  it("builds cost-free snapshots without rate or cost fields", () => {
    const filters = normalizeReportFilters({
      periodStart: dateOnly("2026-07-01"),
      periodEnd: dateOnly("2026-07-31"),
      mode: "COST_FREE",
      view: "USER",
    });

    const snapshot = buildReportSnapshot({
      entries: [
        entry({
          id: "entry-1",
          durationMinutes: 180,
          defaultRates: [rate({ hourlyRate: "999.00", currencyCode: "EUR" })],
        }),
      ],
      filters,
      generatedAt: new Date("2026-07-31T12:00:00.000Z"),
    });

    expect(snapshot).toMatchObject({
      mode: "COST_FREE",
      view: "USER",
      summary: {
        totalMinutes: 180,
        entryCount: 1,
        peopleCount: 1,
        projectCount: 1,
      },
      groups: [
        expect.objectContaining({
          kind: "USER",
          label: "Contractor Example",
          totalMinutes: 180,
        }),
      ],
      warnings: [],
    });
    expect(JSON.stringify(snapshot)).not.toContain("hourlyRate");
    expect(JSON.stringify(snapshot)).not.toContain("amount");
    expect(JSON.stringify(snapshot)).not.toContain("999.00");
  });

  it("builds internal project-view snapshots with effective rates and currency totals", () => {
    const filters = normalizeReportFilters({
      periodStart: dateOnly("2026-07-01"),
      periodEnd: dateOnly("2026-07-31"),
      mode: "INTERNAL",
      view: "PROJECT",
    });

    const snapshot = buildReportSnapshot({
      entries: [
        entry({
          id: "entry-1",
          durationMinutes: 120,
          defaultRates: [rate({ id: "member-rate", hourlyRate: "100.00" })],
          overrideRates: [rate({ id: "override-rate", hourlyRate: "150.00" })],
        }),
        entry({
          id: "entry-2",
          durationMinutes: 60,
          member: {
            id: "member-2",
            email: "employee@example.com",
            displayName: "Employee Example",
            currentProfile: "EMPLOYEE",
          },
          defaultRates: [
            rate({
              id: "employee-rate",
              hourlyRate: "25000.00",
              currencyCode: "HUF",
            }),
          ],
          overrideRates: [
            rate({
              id: "ignored-employee-override",
              hourlyRate: "500.00",
              currencyCode: "EUR",
            }),
          ],
        }),
      ],
      filters,
      generatedAt: new Date("2026-07-31T12:00:00.000Z"),
    });

    expect(snapshot).toMatchObject({
      mode: "INTERNAL",
      summary: {
        totalMinutes: 180,
        entryCount: 2,
        currencyTotals: [
          { currencyCode: "EUR", amount: "300.00" },
          { currencyCode: "HUF", amount: "25000.00" },
        ],
        missingRateLineCount: 0,
        mixedCurrency: true,
      },
      groups: [
        expect.objectContaining({
          kind: "PROJECT",
          label: "Client Portal",
          totalMinutes: 180,
          currencyTotals: [
            { currencyCode: "EUR", amount: "300.00" },
            { currencyCode: "HUF", amount: "25000.00" },
          ],
          mixedCurrency: true,
        }),
      ],
      warnings: [
        {
          code: "MIXED_CURRENCY",
          currencyCodes: ["EUR", "HUF"],
        },
      ],
    });
    expect(snapshot.lines[0]).toMatchObject({
      rate: {
        hourlyRate: "150.00",
        currencyCode: "EUR",
        source: "PROJECT_OVERRIDE",
        sourceRatePeriodId: "override-rate",
      },
      amount: "300.00",
    });
    expect(snapshot.lines[1]).toMatchObject({
      rate: {
        hourlyRate: "25000.00",
        currencyCode: "HUF",
        source: "MEMBER_DEFAULT",
        sourceRatePeriodId: "employee-rate",
      },
      amount: "25000.00",
    });
  });

  it("reports missing internal rates without blocking snapshot generation", () => {
    const filters = normalizeReportFilters({
      periodStart: dateOnly("2026-07-01"),
      periodEnd: dateOnly("2026-07-31"),
      mode: "INTERNAL",
    });

    const snapshot = buildReportSnapshot({
      entries: [
        entry({
          defaultRates: [],
          overrideRates: [],
        }),
      ],
      filters,
      generatedAt: new Date("2026-07-31T12:00:00.000Z"),
    });

    if (snapshot.mode !== "INTERNAL") {
      throw new Error("Expected an internal report snapshot.");
    }

    expect(snapshot.summary.missingRateLineCount).toBe(1);
    expect(snapshot.summary.currencyTotals).toEqual([]);
    expect(snapshot.warnings).toEqual([{ code: "MISSING_RATE", lineCount: 1 }]);
    expect(snapshot.lines[0]).toMatchObject({
      rate: null,
      currencyCode: null,
      amount: null,
    });
  });

  it("uses project overrides only for contractors", () => {
    expect(
      resolveReportLineRate({
        memberProfile: "EMPLOYEE",
        localDate: dateOnly("2026-07-12"),
        memberRates: [rate({ id: "employee-rate", hourlyRate: "80.00" })],
        assignmentRates: [rate({ id: "override-rate", hourlyRate: "150.00" })],
      }),
    ).toEqual({
      hourlyRate: "80.00",
      currencyCode: "EUR",
      source: "MEMBER_DEFAULT",
      sourceRatePeriodId: "employee-rate",
    });

    expect(
      resolveReportLineRate({
        memberProfile: "CONTRACTOR",
        localDate: dateOnly("2026-07-12"),
        memberRates: [rate({ id: "contractor-rate", hourlyRate: "80.00" })],
        assignmentRates: [rate({ id: "override-rate", hourlyRate: "150.00" })],
      }),
    ).toEqual({
      hourlyRate: "150.00",
      currencyCode: "EUR",
      source: "PROJECT_OVERRIDE",
      sourceRatePeriodId: "override-rate",
    });
  });

  /**
   * The disclosure §4 asks for, and the reason it needs its own query.
   *
   * By the time the report is assembled the omitted rows are gone — `buildReportTimeEntryWhere`
   * removed them — so the count cannot be derived from `entries`. Counted from declarations rather
   * than from declared assignments, because an assignment nobody declared against omitted nothing.
   */
  it("counts the members and projects whose declared hours it left out", async () => {
    const db = {
      timeEntry: { findMany: vi.fn().mockResolvedValue([]) },
      project: { findMany: vi.fn().mockResolvedValue([]) },
      projectGroup: { findMany: vi.fn().mockResolvedValue([]) },
      member: { findMany: vi.fn().mockResolvedValue([]) },
      monthlyHourDeclaration: {
        findMany: vi.fn().mockResolvedValue([
          { memberId: "member-1", projectId: "project-nimbus" },
          { memberId: "member-2", projectId: "project-nimbus" },
          // The same member twice: two months of one project is still one member, one project.
          { memberId: "member-1", projectId: "project-nimbus" },
        ]),
      },
    };

    const snapshot = await getTimeEntryReportSnapshot(
      { periodStart: dateOnly("2026-09-01"), periodEnd: dateOnly("2026-09-30") },
      { db, now: () => new Date("2026-10-01T12:00:00.000Z") },
    );

    expect(snapshot.exclusions.declaredHours).toEqual({ memberCount: 2, projectCount: 1 });
  });

  /** A declaration covers a whole month, so it is omitted from a report over any part of it. */
  it("counts a declaration whose month merely overlaps the report period", async () => {
    const db = {
      timeEntry: { findMany: vi.fn().mockResolvedValue([]) },
      project: { findMany: vi.fn().mockResolvedValue([]) },
      projectGroup: { findMany: vi.fn().mockResolvedValue([]) },
      member: { findMany: vi.fn().mockResolvedValue([]) },
      monthlyHourDeclaration: { findMany: vi.fn().mockResolvedValue([]) },
    };

    await getTimeEntryReportSnapshot(
      {
        periodStart: dateOnly("2026-09-07"),
        periodEnd: dateOnly("2026-09-13"),
        memberIds: ["member-1"],
      },
      { db, now: () => new Date("2026-10-01T12:00:00.000Z") },
    );

    expect(db.monthlyHourDeclaration.findMany).toHaveBeenCalledWith({
      where: {
        periodStart: { lte: dateOnly("2026-09-13") },
        periodEnd: { gte: dateOnly("2026-09-07") },
        memberId: { in: ["member-1"] },
      },
      select: { memberId: true, projectId: true },
    });
  });

  /** Declared hours are billable unless the project is internal, so the filter leaves out only those. */
  it.each([
    ["billable", false],
    ["nonbillable", true],
  ] as const)(
    "counts only the declarations the %s filter would show",
    async (billing, isInternal) => {
      const db = {
        timeEntry: { findMany: vi.fn().mockResolvedValue([]) },
        project: { findMany: vi.fn().mockResolvedValue([]) },
        projectGroup: { findMany: vi.fn().mockResolvedValue([]) },
        member: { findMany: vi.fn().mockResolvedValue([]) },
        monthlyHourDeclaration: { findMany: vi.fn().mockResolvedValue([]) },
      };

      await getTimeEntryReportSnapshot(
        {
          periodStart: dateOnly("2026-09-01"),
          periodEnd: dateOnly("2026-09-30"),
          projectGroupIds: ["group-1"],
          billing,
        },
        { db, now: () => new Date("2026-10-01T12:00:00.000Z") },
      );

      expect(db.monthlyHourDeclaration.findMany.mock.calls[0]?.[0].where.project).toEqual({
        groupProjects: { some: { projectGroupId: { in: ["group-1"] } } },
        isInternal,
      });
    },
  );

  it("discloses nothing when nothing was declared", async () => {
    const db = {
      timeEntry: { findMany: vi.fn().mockResolvedValue([]) },
      project: { findMany: vi.fn().mockResolvedValue([]) },
      projectGroup: { findMany: vi.fn().mockResolvedValue([]) },
      member: { findMany: vi.fn().mockResolvedValue([]) },
      monthlyHourDeclaration: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const snapshot = await getTimeEntryReportSnapshot(
      { periodStart: dateOnly("2026-09-01"), periodEnd: dateOnly("2026-09-30") },
      { db, now: () => new Date("2026-10-01T12:00:00.000Z") },
    );

    expect(snapshot.exclusions.declaredHours).toEqual({ memberCount: 0, projectCount: 0 });
  });

  it("builds project group filters against project memberships", () => {
    const filters = normalizeReportFilters({
      periodStart: dateOnly("2026-07-01"),
      periodEnd: dateOnly("2026-07-31"),
      projectGroupIds: ["group-1"],
      memberIds: ["member-1"],
    });

    expect(buildReportTimeEntryWhere(filters)).toEqual({
      deletedAt: null,
      source: { not: "DECLARED" },
      localDate: {
        gte: dateOnly("2026-07-01"),
        lte: dateOnly("2026-07-31"),
      },
      memberId: { in: ["member-1"] },
      project: {
        groupProjects: {
          some: {
            projectGroupId: { in: ["group-1"] },
          },
        },
      },
    });
  });

  /**
   * The report scope takes several projects, groups and members. On a financial screen the
   * failure would be quiet: a clause left as `equals` returns nothing for two selections,
   * and a label list out of order would name the wrong project in the PDF header.
   */
  it("filters by the effective billable value, in the query and on the lines", () => {
    const period = {
      periodStart: dateOnly("2026-07-01"),
      periodEnd: dateOnly("2026-07-31"),
      mode: "INTERNAL" as const,
      view: "USER" as const,
    };
    const where = (billing: "all" | "billable" | "nonbillable") =>
      buildReportTimeEntryWhere(normalizeReportFilters({ ...period, billing }));

    expect(where("all")).not.toHaveProperty("billable");
    expect(where("all")).not.toHaveProperty("OR");
    expect(where("billable")).toMatchObject({ billable: true, project: { isInternal: false } });
    expect(where("nonbillable")).toMatchObject({
      OR: [{ billable: false }, { project: { isInternal: true } }],
    });

    const snapshot = buildReportSnapshot({
      filters: normalizeReportFilters(period),
      generatedAt: new Date("2026-07-31T12:00:00.000Z"),
      entries: [
        entry({ id: "billed", durationMinutes: 60 }),
        entry({ id: "switched-off", durationMinutes: 30, billable: false }),
        entry({ id: "internal", durationMinutes: 15, project: { id: "ops", isInternal: true } }),
      ],
    });

    expect(snapshot.lines.map((line) => [line.id, line.billable])).toEqual(
      expect.arrayContaining([
        ["billed", true],
        ["switched-off", false],
        ["internal", false],
      ]),
    );
    expect(snapshot.summary).toMatchObject({ totalMinutes: 105, nonBillableMinutes: 45 });
  });

  it("costs a non-billable hour like any other, because it is still paid", () => {
    const amounts = [true, false].map((billable) => {
      const snapshot = buildReportSnapshot({
        filters: normalizeReportFilters({
          periodStart: dateOnly("2026-07-01"),
          periodEnd: dateOnly("2026-07-31"),
          mode: "INTERNAL",
          view: "USER",
        }),
        generatedAt: new Date("2026-07-31T12:00:00.000Z"),
        entries: [entry({ billable })],
      });

      return snapshot.mode === "INTERNAL" ? snapshot.summary.currencyTotals : null;
    });

    expect(amounts[0]).toHaveLength(1);
    expect(amounts[1]).toEqual(amounts[0]);
  });

  it("matches any of several projects, groups and members", () => {
    const filters = normalizeReportFilters({
      periodStart: dateOnly("2026-07-01"),
      periodEnd: dateOnly("2026-07-31"),
      projectIds: ["project-1", "project-2"],
      projectGroupIds: ["group-1", "group-2"],
      memberIds: ["member-1", "member-2"],
    });

    expect(buildReportTimeEntryWhere(filters)).toMatchObject({
      memberId: { in: ["member-1", "member-2"] },
      projectId: { in: ["project-1", "project-2"] },
      project: {
        groupProjects: { some: { projectGroupId: { in: ["group-1", "group-2"] } } },
      },
    });
  });

  it("names the chosen scope in the order the filter listed it", async () => {
    const db = {
      timeEntry: { findMany: vi.fn().mockResolvedValue([]) },
      project: {
        // Returned in the opposite order on purpose: the database decides its own ordering.
        findMany: vi.fn().mockResolvedValue([
          { id: "project-2", name: "Helix" },
          { id: "project-1", name: "Apollo" },
        ]),
      },
      projectGroup: { findMany: vi.fn().mockResolvedValue([]) },
      member: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const snapshot = await getTimeEntryReportSnapshot(
      {
        periodStart: dateOnly("2026-07-01"),
        periodEnd: dateOnly("2026-07-01"),
        projectIds: ["project-1", "project-2"],
      },
      { db, now: () => new Date("2026-07-31T12:00:00.000Z") },
    );

    expect(snapshot.filters.projectNames).toEqual(["Apollo", "Helix"]);
  });

  it("drops a scope id that no longer resolves rather than leaving a gap", async () => {
    const db = {
      timeEntry: { findMany: vi.fn().mockResolvedValue([]) },
      project: {
        findMany: vi.fn().mockResolvedValue([{ id: "project-1", name: "Apollo" }]),
      },
      projectGroup: { findMany: vi.fn().mockResolvedValue([]) },
      member: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const snapshot = await getTimeEntryReportSnapshot(
      {
        periodStart: dateOnly("2026-07-01"),
        periodEnd: dateOnly("2026-07-01"),
        projectIds: ["project-1", "deleted-project"],
      },
      { db, now: () => new Date("2026-07-31T12:00:00.000Z") },
    );

    expect(snapshot.filters.projectIds).toEqual(["project-1", "deleted-project"]);
    expect(snapshot.filters.projectNames).toEqual(["Apollo"]);
  });

  it("queries entries by stored member-local dates and keeps involved timezones in the snapshot", async () => {
    const entries = [
      entry({
        id: "entry-1",
        localDate: dateOnly("2026-07-01"),
        timezone: "Europe/Budapest",
        member: {
          timezone: "Europe/Budapest",
        },
      }),
      entry({
        id: "entry-2",
        localDate: dateOnly("2026-07-01"),
        timezone: "America/New_York",
        member: {
          id: "member-2",
          email: "new-york@example.com",
          displayName: "New York User",
          timezone: "America/New_York",
        },
      }),
    ];
    const db = {
      timeEntry: {
        findMany: vi.fn().mockResolvedValue(entries),
      },
      // The scope filters take several values, so the labels are looked up by id list.
      project: {
        findMany: vi.fn().mockResolvedValue([{ id: "project-1", name: "Client Portal" }]),
      },
      projectGroup: {
        findMany: vi.fn().mockResolvedValue([{ id: "group-1", name: "Client Work" }]),
      },
      member: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "member-1",
            email: "contractor@example.com",
            firstName: "Contractor",
            lastName: "Example",
            displayName: "Contractor Example",
          },
        ]),
      },
    };

    const snapshot = await getTimeEntryReportSnapshot(
      {
        periodStart: dateOnly("2026-07-01"),
        periodEnd: dateOnly("2026-07-01"),
        projectIds: ["project-1"],
        projectGroupIds: ["group-1"],
        memberIds: ["member-1"],
      },
      {
        db,
        now: () => new Date("2026-07-31T12:00:00.000Z"),
      },
    );

    expect(db.timeEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
          source: { not: "DECLARED" },
          localDate: {
            gte: dateOnly("2026-07-01"),
            lte: dateOnly("2026-07-01"),
          },
          memberId: { in: ["member-1"] },
          projectId: { in: ["project-1"] },
          project: {
            groupProjects: {
              some: {
                projectGroupId: { in: ["group-1"] },
              },
            },
          },
        },
      }),
    );
    expect(snapshot.period).toEqual({
      start: "2026-07-01",
      end: "2026-07-01",
      boundary: "member_timezone",
      timezones: ["America/New_York", "Europe/Budapest"],
    });
    expect(snapshot.filters).toMatchObject({
      projectNames: ["Client Portal"],
      projectGroupNames: ["Client Work"],
      memberNames: ["Contractor Example"],
    });
  });
});
