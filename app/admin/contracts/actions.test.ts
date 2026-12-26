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
  createAmendment: vi.fn(),
  createNextVersion: vi.fn(),
  createOrder: vi.fn(),
  createTermination: vi.fn(async () => ({ id: "new" })),
  finishContract: vi.fn(),
  getDetailsForAssignment: vi.fn(),
  getDetailsForEmployee: vi.fn(),
  getContractForEditing: vi.fn(),
  keepProjectTerms: vi.fn(),
  listAmendmentStatusForAdmin: vi.fn(async () => []),
  listOrderStatusForAdmin: vi.fn(async () => []),
  removeSignedCopy: vi.fn(),
  saveDetailsForAssignment: vi.fn(),
  saveDetailsForEmployee: vi.fn(),
  saveDetailsForLeaver: vi.fn(),
  terminationSchema: (await vi.importActual<typeof service>("@/src/server/contracts/terminations"))
    .terminationSchema,
  saveContractDraft: vi.fn(),
  uploadSignedCopy: vi.fn(),
  withdrawContract: vi.fn(),
}));

const id = "11111111-1111-4111-8111-111111111111";
const contractor = { memberId: id, assignmentId: id };
const employee = { memberId: id, assignmentId: null };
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
const termination: Parameters<typeof actions.createTerminationAction>[0] = {
  memberId: id,
  input: {
    ...{ kind: "mutualTermination", issuedOn: "2027-01-04", leaveDays: "" },
    ...{ lastDay: "2027-01-31", lastWorkingDay: "2027-01-31" },
  },
  fields: { "employee.jobTitle": "Tester" },
  lawConfirmed: false,
  replaces: null,
};
const calls: Record<keyof typeof actions, () => Promise<{ status: string; message?: string }>> = {
  createNextVersionAction: () => actions.createNextVersionAction(id),
  createContractAction: () => actions.createContractAction(contractor, "2027-01-01"),
  createTerminationAction: () => actions.createTerminationAction(termination),
  finishContractAction: () => actions.finishContractAction(id, 3),
  getContractAction: () => actions.getContractAction(id),
  getContractDetailsAction: () => actions.getContractDetailsAction(contractor),
  getContractsToMakeAction: () => actions.getContractsToMakeAction("order", id, "2027-01-01"),
  keepProjectTermsAction: () => actions.keepProjectTermsAction(id),
  removeSignedCopyAction: () => actions.removeSignedCopyAction(id),
  saveContractAction: () => actions.saveContractAction(edit),
  saveContractDetailsAction: () =>
    actions.saveContractDetailsAction(contractor, { "company.seat": "Here" }),
  uploadSignedCopyAction: () => actions.uploadSignedCopyAction(upload({ documentId: id })),
  withdrawContractAction: () => actions.withdrawContractAction(id),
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
      { ...row, state: "signed", previousDiffers: true },
    ] as never);

    const result = await actions.getContractsToMakeAction("order", id, "2027-01-01");
    expect(result.status === "success" && result.data).toHaveLength(3);
  });

  it("makes an amendment for somebody without a project", async () => {
    asAdmin();
    const day = "2027-01-01";
    await actions.createContractAction(employee, day);
    await actions.getContractDetailsAction(employee);
    await actions.saveContractDetailsAction(employee, { "employee.birthPlace": "Here" });
    await actions.uploadSignedCopyAction(upload({ memberId: id, day }));

    expect(service.createAmendment).toHaveBeenCalledWith(
      { memberId: id, effectiveFrom: day, today: "2026-12-23" },
      expect.anything(),
    );
    expect(service.getDetailsForEmployee).toHaveBeenCalledWith(id);
    expect(service.saveDetailsForEmployee).toHaveBeenCalledWith(
      { memberId: id, fields: { "employee.birthPlace": "Here" } },
      expect.anything(),
    );
    expect(service.uploadSignedCopy).toHaveBeenCalledWith(
      expect.objectContaining({ target: { memberId: id, effectiveFrom: day } }),
      expect.anything(),
    );
    expect(service.createOrder).not.toHaveBeenCalled();
  });

  it("saves what the text of a termination misses with the details a termination has", async () => {
    asAdmin();
    const fields = { "employee.jobTitle": "Tester" };
    await actions.saveContractDetailsAction({ ...employee, termination: "employerNotice" }, fields);

    expect(service.saveDetailsForLeaver).toHaveBeenCalledWith(
      { memberId: id, fields },
      expect.anything(),
    );
    expect(service.saveDetailsForEmployee).not.toHaveBeenCalled();
  });

  it("offers an amendment only where a known salary changes", async () => {
    asAdmin();
    const salary = { amount: "345000", currencyCode: "HUF" };
    const row = { memberId: id, salary, effectiveFrom: "2027-01-01", amountDiffers: false };
    vi.mocked(service.listAmendmentStatusForAdmin).mockResolvedValue([
      { ...row, state: "missing" },
      { ...row, state: "original" },
      { ...row, state: "unknown", salary: null, effectiveFrom: null },
    ] as never);

    const result = await actions.getContractsToMakeAction("amendment", id, "2027-01-01");
    expect(result.status === "success" && result.data).toEqual([
      expect.objectContaining({ kind: "amendment", assignmentId: null, state: "missing" }),
    ]);
  });

  it("passes on that the amount was not confirmed, and refuses a missing file", async () => {
    asAdmin();
    await actions.uploadSignedCopyAction(upload({ assignmentId: id, day: "2027-01-01" }));
    expect(service.uploadSignedCopy).toHaveBeenCalledWith(
      expect.objectContaining({
        amountConfirmed: false,
        target: { assignmentId: id, effectiveFrom: "2027-01-01" },
      }),
      expect.objectContaining({ actorMemberId: "admin" }),
    );
    expect(await actions.uploadSignedCopyAction(new FormData())).toMatchObject({
      message: "errors.file_type",
    });
  });

  it("marks a conflict, which the editor treats differently from a failed save", async () => {
    asAdmin();
    vi.mocked(service.saveContractDraft).mockRejectedValue(new service.ContractError("conflict"));
    expect(await actions.saveContractAction(edit)).toEqual({
      status: "error",
      message: "errors.conflict",
      code: "conflict",
    });
  });

  it("logs no message of an unexpected error, which could quote a row", async () => {
    asAdmin();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(service.createOrder).mockRejectedValue(new Error("tax number 00000001"));
    expect(await calls.createContractAction()).toEqual({
      status: "error",
      message: "errors.failed",
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("00000001");
    log.mockRestore();
  });
});
