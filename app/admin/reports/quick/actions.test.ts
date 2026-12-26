import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthorizationError } from "@/src/server/auth/session";
import * as service from "@/src/server/quick";
import * as actions from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/src/server/auth/app-access", () => ({ requireAdminAppMemberForAction: vi.fn() }));
vi.mock("@/src/server/quick", async () => ({
  ...(await vi.importActual<object>("@/src/server/quick/errors")),
  approvePayslip: vi.fn(),
  correctInvoiceNumber: vi.fn(async () => ({ sharedWith: [] })),
  decideQuickSuspect: vi.fn(),
  getPayslipSplit: vi.fn(),
  requestInvoiceSend: vi.fn(),
  saveQuickPairing: vi.fn(),
  suggestInvoiceNumbers: vi.fn(),
  syncQuickCostTypes: vi.fn(),
}));

const id = "11111111-1111-4111-8111-111111111111";
const payslip = { payslipId: id, grossAmount: "880000" };
const suspect = { invoiceId: id, expenseId: 7, isSame: true };
const correction = { invoiceId: id, from: "11111111-11111111", to: "E-6", isShared: false };
const fingerprint = "f".repeat(64);
const calls: Record<keyof typeof actions, () => Promise<{ status: string }>> = {
  fetchQuickCostTypesAction: () => actions.fetchQuickCostTypesAction(),
  saveQuickPairingAction: () =>
    actions.saveQuickPairingAction({
      projects: [{ projectId: id, costType: { name: "Atlas" } }],
      members: [{ memberId: id, partnerId: 5, restCostType: null }],
      settings: { salaryCostType: { id }, internalCostType: undefined },
    }),
  sendQuickInvoiceAction: () => actions.sendQuickInvoiceAction(id),
  decideQuickSuspectAction: () => actions.decideQuickSuspectAction(suspect),
  suggestQuickInvoiceNumbersAction: () => actions.suggestQuickInvoiceNumbersAction(id),
  correctQuickInvoiceNumberAction: () => actions.correctQuickInvoiceNumberAction(correction),
  getQuickPayslipSplitAction: () => actions.getQuickPayslipSplitAction(payslip),
  approveQuickPayslipAction: () => actions.approveQuickPayslipAction({ ...payslip, fingerprint }),
};
const services = [
  ...[service.requestInvoiceSend, service.saveQuickPairing, service.syncQuickCostTypes],
  ...[service.getPayslipSplit, service.approvePayslip, service.decideQuickSuspect],
  ...[service.suggestInvoiceNumbers, service.correctInvoiceNumber],
];
const called = () => services.filter((mock) => vi.mocked(mock).mock.calls.length);
const asAdmin = () =>
  vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({
    member: { id: "a", timezone: "Europe/Budapest" },
  } as never);

beforeEach(() => vi.clearAllMocks());

describe("QUiCK actions", () => {
  it("covers every action the module exports", () => {
    expect(Object.keys(calls).sort()).toEqual(Object.keys(actions).sort());
  });

  it.each(Object.entries(calls))("%s refuses a non-admin", async (_name, call) => {
    vi.mocked(requireAdminAppMemberForAction).mockRejectedValue(new AuthorizationError("no"));
    expect(await call()).toEqual({ status: "error", message: "pairing.errors.notAllowed" });
    expect(called()).toEqual([]);
  });

  it.each(Object.entries(calls))("%s works for an admin", async (_name, call) => {
    asAdmin();
    expect((await call()).status).toBe("success");
    expect(called()).toHaveLength(1);
  });

  it("refuses what the form cannot send", async () => {
    asAdmin();
    for (const changes of [
      { projects: [{ projectId: "x", costType: null }] },
      { members: [{ memberId: id, partnerId: -1 }] },
      { projects: [{ projectId: id, costType: { id, name: "Both" } }] },
      { everything: true },
    ]) {
      expect(await actions.saveQuickPairingAction(changes as never)).toEqual({
        ...{ status: "error", message: "pairing.errors.fixFields" },
      });
    }
    expect(await actions.sendQuickInvoiceAction("x")).toMatchObject({ status: "error" });
    for (const input of [{ ...suspect, expenseId: 0 }, { ...suspect, isSame: "no" }, null]) {
      expect(await actions.decideQuickSuspectAction(input as never)).toMatchObject({
        status: "error",
      });
    }
    expect(await actions.suggestQuickInvoiceNumbersAction("x")).toMatchObject({ status: "error" });
    for (const input of [
      { ...correction, invoiceId: "x" },
      { ...correction, isShared: "yes" },
    ]) {
      expect(await actions.correctQuickInvoiceNumberAction(input as never)).toMatchObject({
        status: "error",
      });
    }
    for (const input of [
      { ...payslip, payslipId: "x" },
      { ...payslip, today: "2030-01-01" },
    ]) {
      expect(await actions.getQuickPayslipSplitAction(input)).toMatchObject({ status: "error" });
    }
    expect(await actions.approveQuickPayslipAction({ ...payslip, fingerprint: "" })).toMatchObject({
      status: "error",
    });
    expect(called()).toEqual([]);
  });

  it("sends the invoice as the admin who asked", async () => {
    asAdmin();
    await calls.sendQuickInvoiceAction();
    expect(vi.mocked(service.requestInvoiceSend).mock.calls[0]).toEqual([
      id,
      expect.objectContaining({ actorMemberId: "a" }),
    ]);
  });

  it("decides about the item that was on the page, as the admin who looked", async () => {
    asAdmin();
    expect(await calls.decideQuickSuspectAction()).toEqual({
      ...{ status: "success", message: "pairing.success.itemConfirmed" },
    });
    expect(vi.mocked(service.decideQuickSuspect).mock.calls[0]).toEqual([
      suspect,
      expect.objectContaining({ actorMemberId: "a" }),
    ]);
  });

  it("corrects a number as the admin who asked, and asks back when another month has it", async () => {
    asAdmin();
    expect(await calls.correctQuickInvoiceNumberAction()).toEqual({
      ...{ status: "success", message: "pairing.success.numberCorrected" },
    });
    expect(vi.mocked(service.correctInvoiceNumber).mock.calls[0]).toEqual([
      correction,
      expect.objectContaining({ actorMemberId: "a" }),
    ]);
    vi.mocked(service.correctInvoiceNumber).mockResolvedValueOnce({ sharedWith: ["2026-08"] });
    expect(await calls.correctQuickInvoiceNumberAction()).toEqual({
      ...{ status: "shared", months: ["2026-08"] },
    });
  });

  it("approves the split that was looked at, on the admin's own day", async () => {
    asAdmin();
    await calls.approveQuickPayslipAction();
    expect(vi.mocked(service.approvePayslip).mock.calls[0]).toEqual([
      { ...payslip, fingerprint, today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      expect.objectContaining({ actorMemberId: "a" }),
    ]);
  });

  it("says why something was refused, and logs no detail of what went wrong", async () => {
    asAdmin();
    vi.mocked(service.saveQuickPairing).mockRejectedValue(new service.QuickError("invalid_name"));
    expect(await calls.saveQuickPairingAction()).toEqual({
      ...{ status: "error", message: "quickErrors.invalid_name" },
    });

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(service.syncQuickCostTypes).mockRejectedValue(new TypeError("Partner Name"));
    expect(await calls.fetchQuickCostTypesAction()).toEqual({
      ...{ status: "error", message: "pairing.errors.failed" },
    });
    expect(log.mock.calls).toEqual([["[quick] action failed", "TypeError"]]);
    log.mockRestore();
  });
});
