import { describe, expect, it } from "vitest";

import { buildAttendanceLogged } from "./attendance-logged";

const projects = new Map([
  ["p-alpha", { id: "p-alpha", name: "Alpha", colorToken: "blue" }],
  ["p-beta", { id: "p-beta", name: "Beta", colorToken: "not-a-token" }],
  ["p-gamma", { id: "p-gamma", name: "Gamma", colorToken: "rose" }],
]);

describe("buildAttendanceLogged", () => {
  it("sums each member's projects and orders them largest first", () => {
    const logged = buildAttendanceLogged(
      [
        { memberId: "m1", projectId: "p-alpha", minutes: 600 },
        { memberId: "m1", projectId: "p-gamma", minutes: 4200 },
        { memberId: "m2", projectId: "p-alpha", minutes: 90 },
      ],
      projects,
    );

    expect(logged.m1).toEqual({
      minutes: 4800,
      projects: [
        { projectId: "p-gamma", name: "Gamma", colorToken: "rose", minutes: 4200 },
        { projectId: "p-alpha", name: "Alpha", colorToken: "blue", minutes: 600 },
      ],
    });
    expect(logged.m2?.minutes).toBe(90);
  });

  it("breaks a tie by name", () => {
    const logged = buildAttendanceLogged(
      [
        { memberId: "m1", projectId: "p-gamma", minutes: 60 },
        { memberId: "m1", projectId: "p-alpha", minutes: 60 },
      ],
      projects,
    );
    expect(logged.m1?.projects.map((project) => project.name)).toEqual(["Alpha", "Gamma"]);
  });

  it("drops empty sums and leaves a member who logged nothing out", () => {
    const logged = buildAttendanceLogged(
      [{ memberId: "m1", projectId: "p-alpha", minutes: 0 }],
      projects,
    );
    expect(logged).toEqual({});
  });

  it("falls back to the default colour and to the id for an unknown project", () => {
    const logged = buildAttendanceLogged(
      [
        { memberId: "m1", projectId: "p-beta", minutes: 30 },
        { memberId: "m1", projectId: "p-gone", minutes: 15 },
      ],
      projects,
    );
    expect(logged.m1?.projects).toEqual([
      { projectId: "p-beta", name: "Beta", colorToken: "teal", minutes: 30 },
      { projectId: "p-gone", name: "p-gone", colorToken: "teal", minutes: 15 },
    ]);
  });
});
