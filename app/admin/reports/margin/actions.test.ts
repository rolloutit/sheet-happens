import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthorizationError } from "@/src/server/auth/session";
import * as service from "@/src/server/margin";
import * as actions from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/src/server/auth/app-access", () => ({ requireAdminAppMemberForAction: vi.fn() }));
vi.mock("@/src/server/margin", async () => ({
  ...(await vi.importActual<object>("@/src/server/margin/errors")),
  removeEmployerContribution: vi.fn(),
  saveExchangeRates: vi.fn(),
  setEmployerContribution: vi.fn(),
}));

const calls: Record<keyof typeof actions, () => Promise<{ status: string }>> = {
  removeEmployerContributionAction: () =>
    actions.removeEmployerContributionAction("11111111-1111-4111-8111-111111111111"),
  saveExchangeRatesAction: () =>
    actions.saveExchangeRatesAction([{ month: "2026-10", currencyCode: "EUR", hufRate: "400" }]),
  setEmployerContributionAction: () =>
    actions.setEmployerContributionAction({ month: "2026-10", percent: "13" }),
};
const services = Object.values(service).filter((value) => vi.isMockFunction(value));
const called = () =>
  services.filter((mock) => vi.mocked(mock as never as () => void).mock.calls.length);

beforeEach(() => vi.clearAllMocks());

describe("margin actions", () => {
  it("covers every action the module exports", () => {
    expect(Object.keys(calls).sort()).toEqual(Object.keys(actions).sort());
  });

  it.each(Object.entries(calls))("%s refuses a non-admin", async (_name, call) => {
    vi.mocked(requireAdminAppMemberForAction).mockRejectedValue(new AuthorizationError("no"));
    expect(await call()).toEqual({ status: "error", message: "errors.notAllowed" });
    expect(called()).toEqual([]);
  });

  it.each(Object.entries(calls))("%s works for an admin", async (_name, call) => {
    vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({ member: { id: "a" } } as never);
    expect((await call()).status).toBe("success");
    expect(called()).toHaveLength(1);
  });

  it("says why something was refused", async () => {
    vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({ member: { id: "a" } } as never);
    vi.mocked(service.setEmployerContribution).mockRejectedValue(
      new service.MarginError("invalid_percent"),
    );
    expect(await calls.setEmployerContributionAction()).toEqual({
      ...{ status: "error", message: "errors.invalid_percent" },
    });
  });
});
