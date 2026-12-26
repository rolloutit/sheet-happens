import { describe, expect, it } from "vitest";

import { buildPeopleWhere, mapMemberToPersonRow, normalizePeopleFilters } from "./people";
import type { PeopleMemberRow } from "./people";

const baseMember: PeopleMemberRow = {
  id: "member-1",
  authUserId: "auth-user-1",
  email: "alex@example.com",
  firstName: "Alex",
  lastName: "Taylor",
  displayName: "Alex Taylor",
  role: "MEMBER",
  status: "ACTIVE",
  currentProfile: "CONTRACTOR",
  defaultCurrencyCode: "EUR",
  timezone: "Europe/Budapest",
  locale: "en",
  defaultTrackingMode: "TRACKED",
  weeklyTargetMinutes: null,
  deletedAt: null,
  anonymizedAt: null,
};

describe("mapMemberToPersonRow", () => {
  it("maps active contractors to people table rows", () => {
    expect(mapMemberToPersonRow(baseMember)).toEqual({
      id: "member-1",
      name: "Alex Taylor",
      email: "alex@example.com",
      firstName: "Alex",
      lastName: "Taylor",
      displayName: "Alex Taylor",
      profile: "Contractor",
      profileValue: "CONTRACTOR",
      role: "Member",
      roleValue: "MEMBER",
      state: "active",
      currency: "EUR",
      defaultCurrencyCode: "EUR",
      timezone: "Europe/Budapest",
      locale: "en",
      defaultTrackingMode: "TRACKED",
      weeklyTargetMinutes: null,
      anonymized: false,
      hasAuthUser: true,
    });
  });

  it("marks an anonymized member and hides the stand-in address", () => {
    expect(
      mapMemberToPersonRow({
        ...baseMember,
        email: "anonymous-7@anonymized.invalid",
        status: "DELETED",
        deletedAt: new Date("2026-12-01T00:00:00.000Z"),
        anonymizedAt: new Date("2026-12-02T00:00:00.000Z"),
      }),
    ).toMatchObject({ anonymized: true, email: "", state: "locked" });
  });

  it("says of an anonymized member only whether a termination is kept", () => {
    const gone = { ...baseMember, anonymizedAt: new Date("2026-12-02T00:00:00.000Z") };
    const kept = (member: PeopleMemberRow) => mapMemberToPersonRow(member).hasKeptTermination;
    expect(kept({ ...gone, _count: { contractDocuments: 1 } })).toBe(true);
    expect(kept({ ...gone, _count: { contractDocuments: 0 } })).toBeUndefined();
    expect(kept({ ...baseMember, _count: { contractDocuments: 1 } })).toBeUndefined();
  });

  it("falls back to composed name and maps invited employees", () => {
    expect(
      mapMemberToPersonRow({
        ...baseMember,
        displayName: "",
        status: "INVITED",
        currentProfile: "EMPLOYEE",
      }),
    ).toMatchObject({
      name: "Alex Taylor",
      profile: "Employee",
      profileValue: "EMPLOYEE",
      state: "invited",
    });
  });

  it("maps the next scheduled profile transition", () => {
    expect(
      mapMemberToPersonRow({
        ...baseMember,
        profilePeriods: [
          {
            profile: "EMPLOYEE",
            validFrom: new Date("2026-08-01T00:00:00.000Z"),
          },
        ],
      }),
    ).toMatchObject({
      scheduledProfile: "Employee",
      scheduledProfileValue: "EMPLOYEE",
      scheduledProfileValidFrom: "2026-08-01",
    });
  });

  it("treats soft-deleted members as locked", () => {
    expect(
      mapMemberToPersonRow({
        ...baseMember,
        status: "ACTIVE",
        deletedAt: new Date("2026-01-01T00:00:00.000Z"),
      }).state,
    ).toBe("locked");
  });
});

describe("people admin filters", () => {
  it("normalizes supported filters and pagination", () => {
    expect(
      normalizePeopleFilters({
        q: " alex@example.com ",
        state: "active",
        role: "ADMIN",
        profile: "CONTRACTOR",
        page: "3",
        pageSize: "50",
      }),
    ).toEqual({
      query: "alex@example.com",
      states: ["active"],
      role: "ADMIN",
      profile: "CONTRACTOR",
      page: 3,
      pageSize: 50,
    });
  });

  it("falls back from invalid filters and caps page size", () => {
    expect(
      normalizePeopleFilters({
        state: "bad",
        role: "OWNER",
        profile: "VENDOR",
        page: "-1",
        pageSize: "999",
      }),
    ).toEqual({
      query: "",
      states: [],
      role: "",
      profile: "",
      page: 1,
      pageSize: 100,
    });
  });

  it("builds search, state, role, and profile filters", () => {
    expect(
      buildPeopleWhere(
        normalizePeopleFilters({
          q: "anna",
          state: "invited",
          role: "MEMBER",
          profile: "EMPLOYEE",
        }),
      ),
    ).toEqual({
      AND: [
        {
          OR: [
            { email: { contains: "anna", mode: "insensitive" } },
            { firstName: { contains: "anna", mode: "insensitive" } },
            { lastName: { contains: "anna", mode: "insensitive" } },
            { displayName: { contains: "anna", mode: "insensitive" } },
          ],
        },
        {
          status: { in: ["INVITED"] },
          deletedAt: null,
        },
        {
          role: "MEMBER",
        },
        {
          currentProfile: "EMPLOYEE",
        },
      ],
    });
  });

  /**
   * The state filter takes several values, and `locked` is the awkward one: it is a
   * soft-delete marker rather than a member status, so it cannot join the same `in`.
   */
  it("matches any of several states", () => {
    expect(buildPeopleWhere(normalizePeopleFilters({ state: ["active", "invited"] }))).toEqual({
      status: { in: ["ACTIVE", "INVITED"] },
      deletedAt: null,
    });
  });

  it("reads locked picked alongside a real status as either", () => {
    expect(buildPeopleWhere(normalizePeopleFilters({ state: ["locked", "active"] }))).toEqual({
      OR: [
        { OR: [{ status: "DELETED" }, { deletedAt: { not: null } }] },
        { status: { in: ["ACTIVE"] }, deletedAt: null },
      ],
    });
  });

  it("maps locked state to archived members", () => {
    expect(buildPeopleWhere(normalizePeopleFilters({ state: "locked" }))).toEqual({
      OR: [
        {
          status: "DELETED",
        },
        {
          deletedAt: {
            not: null,
          },
        },
      ],
    });
  });
});
