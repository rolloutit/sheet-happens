import { beforeEach, describe, expect, it, vi } from "vitest";

const getAppAccessState = vi.hoisted(() => vi.fn());
const listInactiveMembers = vi.hoisted(() => vi.fn());

vi.mock("@/src/server/auth/app-access", () => ({ getAppAccessState }));
vi.mock("./inactive-members", () => ({ listInactiveMembers }));

import { getShellAttention } from "./shell-attention";

const access = (role: string, status = "active") => ({
  status,
  member: { role, timezone: "Europe/Budapest" },
});

beforeEach(() => {
  vi.resetAllMocks();
  getAppAccessState.mockResolvedValue(access("ADMIN"));
  listInactiveMembers.mockResolvedValue([{ snoozedUntil: null }]);
});

describe("getShellAttention", () => {
  it("marks People while an inactive member waits for a decision", async () => {
    await expect(getShellAttention()).resolves.toEqual({ people: true });
  });

  it("does not count snoozed members", async () => {
    listInactiveMembers.mockResolvedValue([{ snoozedUntil: "2027-12-01" }]);
    await expect(getShellAttention()).resolves.toEqual({ people: false });
    listInactiveMembers.mockResolvedValue([]);
    await expect(getShellAttention()).resolves.toEqual({ people: false });
  });

  it("asks only for a signed-in admin", async () => {
    for (const state of [
      access("MEMBER"),
      access("ADMIN", "second_factor_required"),
      { status: "anonymous", member: null },
    ]) {
      getAppAccessState.mockResolvedValue(state);
      await expect(getShellAttention()).resolves.toEqual({ people: false });
    }
    expect(listInactiveMembers).not.toHaveBeenCalled();
  });

  it("keeps the page when the query fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    listInactiveMembers.mockRejectedValue(new Error("down"));
    await expect(getShellAttention()).resolves.toEqual({ people: false });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});
