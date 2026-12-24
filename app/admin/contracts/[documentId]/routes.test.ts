import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { AuthenticationError, AuthorizationError } from "@/src/server/auth/session";
import { ContractError, createContractFile, createSignedCopyReadUrl } from "@/src/server/contracts";
import { GET as getFile } from "./file/route";
import { GET as getSigned } from "./signed/route";

vi.mock("@/src/server/auth/app-access", () => ({ requireAdminAppMemberForAction: vi.fn() }));
vi.mock("@/src/server/contracts", async () => ({
  ...(await vi.importActual<object>("@/src/server/contracts/errors")),
  createContractFile: vi.fn(),
  createSignedCopyReadUrl: vi.fn(),
}));

const id = "11111111-1111-4111-8111-111111111111";
const file = (query = "?lang=hu&format=docx", documentId = id) =>
  getFile(new Request(`http://localhost/admin/contracts/${documentId}/file${query}`), {
    params: Promise.resolve({ documentId }),
  });
const signed = (documentId = id) =>
  getSigned(new Request(`http://localhost/admin/contracts/${documentId}/signed`), {
    params: Promise.resolve({ documentId }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAdminAppMemberForAction).mockResolvedValue({ member: { id: "a" } } as never);
  vi.mocked(createContractFile).mockResolvedValue({
    filename: "REF-hu.docx",
    contentType: "application/x-word",
    bytes: Buffer.from("word"),
  });
  vi.mocked(createSignedCopyReadUrl).mockResolvedValue("https://storage.example.com/x.pdf?sig=1");
});

describe("the addresses of an order's files", () => {
  it("give an admin the file, uncached", async () => {
    const response = await file();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("word");
    expect(response.headers.get("Content-Disposition")).toContain("REF-hu.docx");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await signed()).headers.get("location")).toContain("storage.example.com");
  });

  it("answer a member as if the document did not exist, without looking for it", async () => {
    vi.mocked(requireAdminAppMemberForAction).mockRejectedValue(new AuthorizationError("no"));
    expect((await file()).status).toBe(404);
    expect((await file("?lang=xx")).status).toBe(404);
    expect((await signed()).status).toBe(404);
    expect(createContractFile).not.toHaveBeenCalled();
    expect(createSignedCopyReadUrl).not.toHaveBeenCalled();
  });

  it("ask a signed-out visitor to sign in", async () => {
    vi.mocked(requireAdminAppMemberForAction).mockRejectedValue(new AuthenticationError("no"));
    expect((await file()).status).toBe(401);
    expect((await signed()).status).toBe(401);
  });

  it("have nothing for a draft, a wrong language or a wrong id", async () => {
    vi.mocked(createContractFile).mockRejectedValue(new ContractError("wrong_status"));
    expect((await file()).status).toBe(404);
    expect((await file("?lang=de&format=docx")).status).toBe(404);
    expect((await file(undefined, "nope")).status).toBe(404);
    expect((await signed("nope")).status).toBe(404);
  });

  it("say that a PDF could not be made", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(createContractFile).mockRejectedValue(new ContractError("render_failed"));
    expect((await file()).status).toBe(500);
    log.mockRestore();
  });
});
