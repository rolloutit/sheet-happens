import { describe, expect, it, vi } from "vitest";

import { findQuickEntries, type QuickEntryClient } from "./quick-entry";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
/** A Thursday, well after the weekly lock went live. */
const NOW = new Date("2027-02-18T10:00:00.000Z");

const project = (name: string, trackingMode: "TRACKED" | "DECLARED" = "TRACKED") => ({
  id: `assignment-${name}`,
  validFrom: day("2026-01-01"),
  validTo: null,
  trackingMode,
  project: { id: name, name, colorToken: "cyan", startsOn: null, endsOn: null, isInternal: false },
});

function createDb({
  projects = [project("Atlas Platform"), project("Atlas Support"), project("Nimbus")],
  used = [] as [project: string, description: string, on: string][],
  lockedMonth = false,
  onLeave = false,
  role = "MEMBER",
} = {}) {
  return {
    member: {
      findUnique: vi.fn(async () => ({
        role,
        timezone: "Europe/Budapest",
        durationDisplayFormat: "DECIMAL_HOURS",
        defaultTrackingMode: "TRACKED",
        deletedAt: null,
      })),
    },
    projectAssignment: { findMany: vi.fn(async () => projects) },
    periodLock: {
      findMany: vi.fn(async () => (lockedMonth ? [{ periodStart: day("2027-02-01") }] : [])),
    },
    timeReopening: { findMany: vi.fn(async () => []) },
    leave: {
      findMany: vi.fn(async () =>
        onLeave ? [{ startDate: day("2027-02-15"), endDate: day("2027-02-19") }] : [],
      ),
    },
    timeEntry: {
      groupBy: vi.fn(async () =>
        used.map(([projectId, description, on]) => ({
          projectId,
          description,
          _count: { _all: 1 },
          _max: { localDate: day(on) },
        })),
      ),
    },
  };
}

const find = (text: string, db = createDb()) =>
  findQuickEntries({ memberId: "me", text, now: NOW }, { db: db as unknown as QuickEntryClient });

describe("findQuickEntries", () => {
  it("asks the database nothing for an ordinary search", async () => {
    const db = createDb();
    expect(await find("atlas code review", db)).toBeNull();
    expect(db.member.findUnique).not.toHaveBeenCalled();
  });

  it("reads everything for the member it was asked for, on that day", async () => {
    const db = createDb();
    await find("2h yesterday nimbus review", db);

    for (const query of [
      db.projectAssignment.findMany,
      db.periodLock.findMany,
      db.leave.findMany,
      db.timeEntry.groupBy,
    ]) {
      expect(query).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ memberId: "me" }) }),
      );
    }
    expect(db.projectAssignment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ validFrom: { lte: day("2027-02-17") } }),
      }),
    );
  });

  it("offers each project it can mean, the one used last on top", async () => {
    const db = createDb({ used: [["Atlas Support", "Call", "2027-02-16"]] });
    expect(await find("2h30 atlas code review", db)).toMatchObject({
      problem: null,
      entries: [
        {
          projectId: "Atlas Support",
          description: "code review",
          durationMinutes: 150,
          localDate: "2027-02-18",
        },
        { projectId: "Atlas Platform", description: "code review" },
      ],
    });
  });

  it("uses the member's own spelling, and offers what the words are the start of", async () => {
    const used: [string, string, string][] = [
      ["Nimbus", "Code review", "2027-02-16"],
      ["Nimbus", "Code review follow-up", "2027-02-15"],
      ["Nimbus", "C++ build", "2027-02-14"],
    ];
    const descriptions = async (text: string) =>
      (await find(text, createDb({ used })))?.entries.map(({ description }) => description);

    expect(await descriptions("1h nimbus code review")).toEqual([
      "Code review",
      "Code review follow-up",
    ]);
    expect((await descriptions("1h nimbus c# build"))?.[0]).toBe("c# build");
    // What was typed stays on top: Enter must not log something else.
    expect((await descriptions("1h nimbus code rev"))?.[0]).toBe("code rev");
  });

  it("needs no project name when there is only one to log on", async () => {
    const db = createDb({ projects: [project("Nimbus"), project("Retainer", "DECLARED")] });
    expect((await find("1h code review", db))?.entries).toMatchObject([
      { projectId: "Nimbus", description: "code review" },
    ]);
  });

  it.each([
    ["2h", {}, "PROJECT_MISSING"],
    ["2h something else", {}, "PROJECT_MISSING"],
    ["2h nimbus", {}, "DESCRIPTION_MISSING"],
    // Not "support" on Atlas Platform.
    ["2h atlas support", {}, "DESCRIPTION_MISSING"],
    [`2h nimbus ${"x".repeat(1001)}`, {}, "DESCRIPTION_TOO_LONG"],
    ["2h 2027-02-19 nimbus review", {}, "DATE_IN_FUTURE"],
    ["2h nimbus review", { lockedMonth: true }, "PERIOD_LOCKED"],
    ["2h nimbus review", { onLeave: true }, "DAY_ON_LEAVE"],
    [
      "2h retainer review",
      { projects: [project("Nimbus"), project("Retainer", "DECLARED")] },
      "PROJECT_DECLARES_MONTHLY",
    ],
  ])("says why %j cannot be saved (%j)", async (text, state, problem) => {
    expect(await find(text, createDb(state))).toMatchObject({ problem, entries: [] });
  });

  it("knows the weekly lock, which does not hold an admin", async () => {
    vi.stubEnv("TIME_LOCK_STARTS_AT", "2027-01-04T23:00:00.000Z");
    const line = "2h 2027-02-08 nimbus review";

    expect(await find(line)).toMatchObject({ problem: "DATE_CLOSED" });
    expect(await find(line, createDb({ role: "ADMIN" }))).toMatchObject({ problem: null });
    vi.unstubAllEnvs();
  });

  it("offers nothing to somebody without a project", async () => {
    expect(await find("2h atlas review", createDb({ projects: [] }))).toBeNull();
  });
});
