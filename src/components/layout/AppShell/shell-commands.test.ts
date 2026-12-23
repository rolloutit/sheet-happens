import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import hu from "@/messages/hu.json";
import { scoreMatch } from "@/src/lib/search-match";
import { buildShellCommands } from "./shell-commands";

type Input = Parameters<typeof buildShellCommands>[0];

function build(locale: "hu" | "en", input: Partial<Input> = {}) {
  const messages = locale === "hu" ? hu : en;
  const translator = (namespace: "AppShell" | "Settings") =>
    createTranslator({ locale, messages, namespace }) as unknown as Input["t"];

  return buildShellCommands({
    t: translator("AppShell"),
    tSettings: translator("Settings"),
    role: "admin",
    profile: "employee",
    language: "en",
    timerRunning: false,
    timerStopping: false,
    ...input,
  });
}

const ids = (input: Partial<Input>) => build("en", input).map((command) => command.id);

describe("buildShellCommands", () => {
  it("gives every command its own id", () => {
    const all = ids({});
    expect(new Set(all).size).toBe(all.length);
  });

  it("offers a non-admin no admin page or function", () => {
    for (const profile of ["employee", "contractor"] as const) {
      const commands = build("en", { role: profile, profile });

      expect(commands.filter((command) => command.href?.startsWith("/admin"))).toEqual([]);
      expect(commands.map((command) => command.id)).not.toContain("settings:payroll");
    }
  });

  it("follows the profile, for an admin too", () => {
    expect(ids({ profile: "employee" })).toEqual(
      expect.arrayContaining(["page:payslips", "page:leave", "record-leave"]),
    );
    expect(ids({ profile: "employee" })).not.toContain("page:timesheets");
    expect(ids({ profile: "contractor" })).toContain("page:timesheets");
    expect(ids({ profile: "contractor" })).not.toContain("record-leave");
  });

  it("offers to stop a running timer instead of starting one", () => {
    const timer = (timerRunning: boolean) =>
      build("en", { timerRunning }).find((command) => command.id === "timer");

    expect(timer(false)?.href).toBe("/time?new=timer");
    expect(timer(true)?.action).toBe("stop-timer");
    expect(timer(true)?.disabled).toBe(false);
  });

  it("does not offer a second stop while the first is on its way", () => {
    const stopping = build("en", { timerRunning: true, timerStopping: true });

    expect(stopping.find((command) => command.id === "timer")?.disabled).toBe(true);
  });

  it.each([
    ["contractor", "en", false],
    ["employee", "hu", true],
  ] as const)("finds every command by its name in both languages (%s)", (profile, language, on) => {
    const input = { profile, language, timerRunning: on };
    const hungarian = build("hu", input);
    const english = build("en", input);

    hungarian.forEach((command, index) => {
      const other = english[index];
      expect(other.id).toBe(command.id);
      expect(scoreMatch(command, other.label), `"${other.label}" in Hungarian`).toBeGreaterThan(0);
      expect(scoreMatch(other, command.label), `"${command.label}" in English`).toBeGreaterThan(0);
    });
  });
});
