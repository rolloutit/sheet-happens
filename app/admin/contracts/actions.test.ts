import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthorizationError } from "@/src/server/auth/session";
import * as service from "@/src/server/contracts";
import * as actions from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/src/server/auth/app-access", () => ({ requireAdminAppMemberForAction: vi.fn() }));
vi.mock("@/src/server/time-tracking", () => ({ getTodayIsoInTimezone: () => "2026-12-23" }));
vi.mock("@/src/server/contracts", async () => ({
  ...(await vi.importActual<object>("@/src/server/contracts/errors")),
  createNextVersion: vi.fn(),
  createOrder: vi.fn(),
  finishOrder: vi.fn(),
  getDetailsForAssignment: vi.fn(),
  getOrderForEditing: vi.fn(),
  keepProjectTerms: vi.fn(),
  listOrderStatusForAdmin: vi.fn(async () => []),
  removeSignedCopy: vi.fn(),
  saveDetailsForAssignment: vi.fn(),
  saveOrderDraft: vi.fn(),
  uploadSignedOrder: vi.fn(),
  withdrawOrder: vi.fn(),
}));

const id = "11111111-1111-4111-8111-111111111111";
const edit = {
  documentId: id,
  revision: 0,
  content: { hu: {}, en: {} },
  issuedOn: "2027-01-01",
  checkLanguage: null,
};
function upload(entries: Record<string, string> = {}) {
  const formData = new FormData();
  formData.set("file", new File(["%PDF-"], "signed.pdf", { type: "application/pdf" }));
  for (const [key, value] of Object.entries(entries)) formData.set(key, value);
  return formData;
}
const calls: Record<keyof typeof actions, () => Promise<{ status: string; message?: string }>> = {
  createNextVersionAction: () => actions.createNextVersionAction(id),
  createOrderAction: () =>
    actions.createOrderAction({ assignmentId: id, effectiveFrom: "2027-01-01" }),
  finishOrderAction: () => actions.finishOrderAction(id, 3),
  getOrderAction: () => actions.getOrderAction(id),
  getOrderDetailsAction: () => actions.getOrderDetailsAction(id),
  getOrdersToMakeAction: () => actions.getOrdersToMakeAction(id, "2027-01-01"),
  keepProjectTermsAction: () => actions.keepProjectTermsAction(id),
  removeSignedCopyAction: () => actions.removeSignedCopyAction(id),
  saveOrderAction: () => actions.saveOrderAction(edit),
  saveOrderDetailsAction: () => actions.saveOrderDetailsAction(id, { "company.seat": "Here" }),
  uploadSignedOrderAction: () => actions.uploadSignedOrderAction(upload({ documentId: id })),
  withdrawOrderAction: () => actions.withdrawOrderAction(id),
};
const services = Object.values(service).filter((value) => vi.isMockFunction(value));
const asAdmin = () =>
  vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({
    member: { id: "admin", timezone: "UTC" },
  } as never);

beforeEach(() => vi.clearAllMocks());

describe("contract actions", () => {
  it("covers every action the module exports", () => {
    expect(Object.keys(calls).sort()).toEqual(Object.keys(actions).sort());
  });

  it.each(Object.entries(calls))("%s gives a non-admin nothing", async (_name, call) => {
    vi.mocked(requireAdminAppMemberForAction).mockRejectedValue(new AuthorizationError("no"));

    expect(await call()).toEqual({ status: "error", message: "errors.not_allowed" });
    for (const mock of services) expect(mock).not.toHaveBeenCalled();
  });

  it.each(Object.entries(calls))("%s works for an admin", async (_name, call) => {
    asAdmin();

    expect((await call()).status).toBe("success");
    expect(
      services.filter((mock) => vi.mocked(mock as never as () => void).mock.calls.length),
    ).toHaveLength(1);
  });

  it("offers only the orders the pay change has left without a document", async () => {
    asAdmin();
    const row = { effectiveFrom: "2027-01-01", state: "missing", amountDiffers: false };
    vi.mocked(service.listOrderStatusForAdmin).mockResolvedValue([
      row,
      { ...row, effectiveFrom: "2026-06-01" },
      { ...row, state: "signed" },
      { ...row, state: "signed", amountDiffers: true },
    ] as never);

    const result = await actions.getOrdersToMakeAction(id, "2027-01-01");
    expect(result.status === "success" && result.data).toHaveLength(2);
  });

  it("passes on that the amount was not confirmed, and refuses a missing file", async () => {
    asAdmin();
    await actions.uploadSignedOrderAction(
      upload({ assignmentId: id, effectiveFrom: "2027-01-01" }),
    );
    expect(service.uploadSignedOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        amountConfirmed: false,
        target: { assignmentId: id, effectiveFrom: "2027-01-01" },
      }),
      expect.objectContaining({ actorMemberId: "admin" }),
    );
    expect(await actions.uploadSignedOrderAction(new FormData())).toMatchObject({
      message: "errors.file_type",
    });
  });

  it("marks a conflict, which the editor treats differently from a failed save", async () => {
    asAdmin();
    vi.mocked(service.saveOrderDraft).mockRejectedValue(new service.ContractError("conflict"));
    expect(await actions.saveOrderAction(edit)).toEqual({
      status: "error",
      message: "errors.conflict",
      code: "conflict",
    });
  });

  it("logs no message of an unexpected error, which could quote a row", async () => {
    asAdmin();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(service.createOrder).mockRejectedValue(new Error("tax number 00000001"));
    expect(await calls.createOrderAction()).toEqual({ status: "error", message: "errors.failed" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("00000001");
    log.mockRestore();
  });
});
