import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOverview: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
  requireAdmin: vi.fn(),
}));

vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("@/src/components/layout/AppShell", () => ({ AppShell: () => null }));
vi.mock("./PersonOverviewView", () => ({ PersonOverviewView: () => null }));
vi.mock("@/src/server/auth/app-access", () => ({
  mapMemberToShellProfile: () => "employee",
  mapMemberToShellUser: () => ({}),
  requireAdminAppMember: mocks.requireAdmin,
}));
vi.mock("@/src/server/users/person-overview", () => ({
  getPersonOverviewForAdmin: mocks.getOverview,
}));

import PersonPage from "./page";

const open = (memberId: string) => PersonPage({ params: Promise.resolve({ memberId }) });

beforeEach(() => {
  mocks.getOverview.mockReset();
  mocks.requireAdmin.mockReset();
  mocks.requireAdmin.mockResolvedValue({ member: { timezone: "Europe/Budapest" } });
});

describe("the person page", () => {
  it("turns everybody else away before it looks the id up", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("REDIRECT"));
    for (const id of ["m-lena", "nobody"]) {
      await expect(open(id)).rejects.toThrow("REDIRECT");
    }
    expect(mocks.getOverview).not.toHaveBeenCalled();
    expect(mocks.notFound).not.toHaveBeenCalled();
  });

  it("is not found when there is nobody to show", async () => {
    mocks.getOverview.mockResolvedValue(null);
    await expect(open("nobody")).rejects.toThrow("NOT_FOUND");
  });

  it("shows whom it found", async () => {
    mocks.getOverview.mockResolvedValue({});
    await expect(open("m-lena")).resolves.toBeTruthy();
    expect(mocks.getOverview).toHaveBeenCalledWith("m-lena", {
      today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
  });
});
