import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthorizationError } from "@/src/server/auth/session";
import * as service from "@/src/server/client-billing";
import * as salaries from "@/src/server/salaries";
import * as payslipSalaries from "@/src/server/salaries/payslip-salaries";
import * as actions from "./client-billing-actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/src/server/auth/app-access", () => ({ requireAdminAppMemberForAction: vi.fn() }));
vi.mock("@/src/server/time-tracking", () => ({ getTodayIsoInTimezone: () => "2026-12-23" }));
vi.mock("@/src/server/client-billing", async () => ({
  ...(await vi.importActual<object>("@/src/server/client-billing/errors")),
  addProjectFee: vi.fn(),
  changePay: vi.fn(),
  getLastClientRate: vi.fn(),
  getPayChangeContext: vi.fn(),
  listProjectFees: vi.fn(),
  removeClientRatePeriod: vi.fn(),
  removeProjectFee: vi.fn(),
}));

vi.mock("@/src/server/salaries", async () => ({
  ...(await vi.importActual<object>("@/src/server/salaries/errors")),
  removeBaseSalary: vi.fn(),
}));
vi.mock("@/src/server/salaries/payslip-salaries", () => ({
  listSalaryProposals: vi.fn(),
  saveFirstSalaries: vi.fn(),
}));

const id = "11111111-1111-4111-8111-111111111111";
const rate = { validFrom: "2027-01-01", hourlyRate: "50", currencyCode: "EUR" };
const pay = { memberId: id, projectAssignmentId: id, internal: null, client: rate };
const firstSalary = { memberId: id, validFrom: "2026-01-01", amount: "654321" };
const calls: Record<keyof typeof actions, () => Promise<{ status: string }>> = {
  addProjectFeeAction: () =>
    actions.addProjectFeeAction({
      projectId: id,
      feeDate: "2027-01-01",
      amount: "100",
      currencyCode: "EUR",
      note: "",
    }),
  changePayAction: () => actions.changePayAction(pay),
  getLastClientRateAction: () => actions.getLastClientRateAction(id, id),
  getPayChangeContextAction: () => actions.getPayChangeContextAction(id),
  getProjectFeesAction: () => actions.getProjectFeesAction(id),
  getSalaryProposalsAction: () => actions.getSalaryProposalsAction(),
  removeBaseSalaryAction: () => actions.removeBaseSalaryAction(id),
  removeClientRateAction: () => actions.removeClientRateAction(id),
  removeProjectFeeAction: () => actions.removeProjectFeeAction(id),
  saveFirstSalariesAction: () => actions.saveFirstSalariesAction([firstSalary]),
};
const services = [service, salaries, payslipSalaries]
  .flatMap((module) => Object.values<unknown>(module))
  .filter((value) => vi.isMockFunction(value));

beforeEach(() => vi.clearAllMocks());

describe("client billing actions", () => {
  it("covers every action the module exports", () => {
    expect(Object.keys(calls).sort()).toEqual(Object.keys(actions).sort());
  });

  it.each(Object.entries(calls))("%s gives a non-admin nothing", async (_name, call) => {
    vi.mocked(requireAdminAppMemberForAction).mockRejectedValue(new AuthorizationError("no"));

    expect(await call()).toEqual({ status: "error", message: "errors.notAllowed" });
    for (const mock of services) expect(mock).not.toHaveBeenCalled();
  });

  it.each(Object.entries(calls))("%s works for an admin", async (_name, call) => {
    vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({
      member: { id: "admin", timezone: "UTC" },
    } as never);

    expect((await call()).status).toBe("success");
    expect(
      services.filter((mock) => vi.mocked(mock as never as () => void).mock.calls.length),
    ).toHaveLength(1);
  });

  it("says which half of a pay change was refused", async () => {
    vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({
      member: { id: "admin", timezone: "UTC" },
    } as never);
    vi.mocked(service.changePay).mockRejectedValue(
      new service.ClientBillingError("client_unchanged"),
    );

    expect(await actions.changePayAction(pay)).toEqual({
      status: "error",
      message: "errors.client_unchanged",
      section: "client",
    });
  });

  it("checks a salary and says when that was refused", async () => {
    vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({
      member: { id: "admin", timezone: "UTC" },
    } as never);
    const salary = {
      ...{ validFrom: "2027-01-01", amount: "345000", currencyCode: "HUF" },
      previous: { validFrom: "2025-03-01", amount: "310000" },
    };
    const change = { ...pay, projectAssignmentId: null, client: null, salary };
    vi.mocked(service.changePay).mockRejectedValue(new salaries.SalaryError("previous_known"));
    expect(await actions.changePayAction(change)).toEqual({
      ...{ status: "error", section: "salary", message: "errors.salary_previous_known" },
    });
    expect(service.changePay).toHaveBeenCalledWith(
      expect.objectContaining({ salary }),
      expect.anything(),
    );

    vi.mocked(service.changePay).mockClear();
    await actions.changePayAction({ ...change, salary: { ...salary, amount: "a lot" } });
    expect(service.changePay).not.toHaveBeenCalled();
  });

  it("saves no salary from the payslips when one of them is not valid", async () => {
    vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({
      member: { id: "admin", timezone: "UTC" },
    } as never);
    const wrong = [{ amount: "654 321" }, { validFrom: "2026-02-30" }, { memberId: "x" }];
    for (const each of wrong) {
      expect(
        await actions.saveFirstSalariesAction([firstSalary, { ...firstSalary, ...each }]),
      ).toEqual({ status: "error", message: "errors.fixFields" });
    }
    expect(payslipSalaries.saveFirstSalaries).not.toHaveBeenCalled();

    vi.mocked(payslipSalaries.saveFirstSalaries).mockRejectedValue(
      new salaries.SalaryError("already_known"),
    );
    expect(await actions.saveFirstSalariesAction([firstSalary])).toMatchObject({
      message: "errors.salary_already_known",
    });
  });

  it("keeps the amounts of a failed save out of the log", async () => {
    vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({
      member: { id: "admin", timezone: "UTC" },
    } as never);
    vi.mocked(service.changePay).mockRejectedValue(new Error("hourly_rate 7777.77 is wrong"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    expect((await actions.changePayAction(pay)).message).toBe("errors.failed");
    expect(JSON.stringify(log.mock.calls)).not.toContain("7777");
    log.mockRestore();
  });
});
