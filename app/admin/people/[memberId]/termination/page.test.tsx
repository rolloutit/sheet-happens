import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getForm: vi.fn(),
  getSummaries: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
  requireAdmin: vi.fn(),
}));

vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/src/components/layout/AppShell", () => ({ AppShell: () => null }));
vi.mock("./TerminationClient", () => ({ TerminationClient: () => null }));
vi.mock("@/src/server/auth/app-access", () => ({
  mapMemberToShellProfile: () => "employee",
  mapMemberToShellUser: () => ({}),
  requireAdminAppMember: mocks.requireAdmin,
}));
vi.mock("@/src/server/contracts", async () => ({
  ...(await vi.importActual<object>("@/src/server/contracts/errors")),
  getTerminationForm: mocks.getForm,
}));
vi.mock("@/src/server/leave", () => ({ getAllowanceSummaries: mocks.getSummaries }));

import { ContractError } from "@/src/server/contracts/errors";
import TerminationPage from "./page";

const id = "11111111-1111-4111-8111-111111111111";
const open = (memberId: string) => TerminationPage({ params: Promise.resolve({ memberId }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue({ member: { timezone: "Europe/Budapest" } });
  mocks.getForm.mockResolvedValue({ memberName: "Kis Elek", draft: null, details: {} });
  mocks.getSummaries.mockResolvedValue([{ remainingHalfDays: 9 }]);
});

describe("the termination page", () => {
  it("turns everybody else away before it looks the id up", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("REDIRECT"));
    await expect(open(id)).rejects.toThrow("REDIRECT");
    await expect(open("nobody")).rejects.toThrow("REDIRECT");
    expect(mocks.getForm).not.toHaveBeenCalled();
    expect(mocks.getSummaries).not.toHaveBeenCalled();
  });

  it("is not found for a contractor, for nobody and for a broken id", async () => {
    await expect(open("nobody")).rejects.toThrow("NOT_FOUND");
    for (const code of ["not_found", "not_an_employee"] as const) {
      mocks.getForm.mockRejectedValue(new ContractError(code));
      await expect(open(id)).rejects.toThrow("NOT_FOUND");
    }
  });

  it("does not hide any other failure", async () => {
    mocks.getForm.mockRejectedValue(new Error("the database is away"));
    await expect(open(id)).rejects.toThrow("the database is away");
  });

  it("opens for an employee", async () => {
    await expect(open(id)).resolves.toBeTruthy();
    expect(mocks.getForm).toHaveBeenCalledWith(id);
  });
});
