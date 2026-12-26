// @vitest-environment node
/**
 * The accountant's PDF from review to saved payslips, on a real Postgres. Runs with `pnpm test:db`.
 * June 2022 is before everything the seed writes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/src/server/leave/holidays", () => ({
  getHolidayCoverage: vi.fn(async () => ({ holidays: [], missingYears: [] })),
}));

import type { PayslipBatchNewEmployee } from "@/src/lib/payslip-batch";
import { prisma } from "@/src/server/db/client";
import type { ObjectStorage } from "@/src/server/storage";
import { inviteMember } from "@/src/server/users/invitations";

import { importPayslipBatch, reviewPayslipBatch } from "./batch";
import { readPrintedPayslip } from "./batch-pages";
import { extractPdfTextItems } from "./pdf-text";
import { uploadPayslip } from "./payslips";
import {
  buildSyntheticPayslipBatchPdf,
  buildSyntheticPayslipPdf,
  type SyntheticPayslip,
} from "./synthetic-payslip-pdf";

const DOMAIN = "@payslip-batch-test.example";
const MONTH = "2022-06";
const now = new Date("2022-07-05T10:00:00Z");
const ELEK = { name: "Batchteszt Elek", taxIdentifier: "1111111111" };
const ANNA = { name: "Batchteszt Anna", taxIdentifier: "2222222222" };
const NEW = { name: "Batchteszt Imre", taxIdentifier: "3333333333" };

const files = new Map<string, Buffer>();
const storage = {
  getObject: async ({ key }: { key: string }) => ({ body: files.get(key)! }),
  putObject: async ({ key, body }: { key: string; body: Uint8Array }) => {
    files.set(key, Buffer.from(body));
    return { bucket: "test", key };
  },
  deleteObject: async ({ key }: { key: string }) => void files.delete(key),
} as unknown as ObjectStorage;

const pdfFile = (bytes: Uint8Array) => ({
  bytes: Buffer.from(bytes),
  originalFilename: "berjegyzek.pdf",
  contentType: "application/pdf",
  byteSize: bytes.byteLength,
});
const batch = (...pages: SyntheticPayslip[]) =>
  pdfFile(
    buildSyntheticPayslipBatchPdf(
      pages.map((page) => ({ header: "2022. június", wage: true, ...page })),
    ),
  );
const newEmployee = (email: string): PayslipBatchNewEmployee => ({
  firstName: "Imre",
  lastName: "Batchteszt",
  email: `${email}${DOMAIN}`,
  startDate: "2022-06-01",
  preset: "FULL_40",
});

describe.runIf(process.env.RUN_DB_TESTS === "1")("a payslip batch in Postgres", () => {
  const ids = { admin: "", elek: "", anna: "" };
  const sendEmail = vi.fn<() => Promise<void>>();
  const deps = {
    storage,
    now,
    invite: (input: Parameters<typeof inviteMember>[0]) =>
      inviteMember(input, { sendEmail: sendEmail as never }),
  };
  const run = (
    file: ReturnType<typeof batch>,
    decisions: Parameters<typeof importPayslipBatch>[0]["decisions"],
  ) => importPayslipBatch({ file, decisions, actorMemberId: ids.admin }, deps);
  const saved = (memberId: string) =>
    prisma.payslip.findMany({
      where: { employeeMemberId: memberId, periodStart: new Date(`${MONTH}-01`) },
      include: { document: true },
    });

  const create = async (firstName: string, email: string) => {
    const member = await prisma.member.create({
      data: {
        ...{ firstName, lastName: "Batchteszt", displayName: `Batchteszt ${firstName}` },
        ...{ email: `${email}${DOMAIN}`, role: "MEMBER", status: "ACTIVE" },
        ...{ currentProfile: "EMPLOYEE", timezone: "Europe/Budapest", locale: "hu-HU" },
      },
    });
    return member.id;
  };

  async function cleanUp() {
    const members = await prisma.member.findMany({
      where: { email: { endsWith: DOMAIN } },
      select: { id: true },
    });
    const memberId = { in: members.map(({ id }) => id) };
    await prisma.leaveBalanceStatement.deleteMany({ where: { memberId } });
    await prisma.leaveAllowance.deleteMany({ where: { memberId } });
    const payslips = await prisma.payslip.findMany({ where: { employeeMemberId: memberId } });
    await prisma.payslip.deleteMany({ where: { employeeMemberId: memberId } });
    await prisma.document.deleteMany({
      where: { id: { in: payslips.map(({ documentId }) => documentId) } },
    });
    await prisma.notification.deleteMany({ where: { memberId } });
    await prisma.employmentSchedule.deleteMany({ where: { memberId } });
    await prisma.memberProfilePeriod.deleteMany({ where: { memberId } });
    await prisma.invitation.deleteMany({ where: { memberId } });
    await prisma.member.deleteMany({ where: { id: memberId } });
    files.clear();
  }

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    ids.admin = (await prisma.member.findFirstOrThrow({ where: { role: "ADMIN" } })).id;
  });
  beforeEach(async () => {
    sendEmail.mockReset().mockResolvedValue(undefined);
    await cleanUp();
    ids.elek = await create("Elek", "elek");
    ids.anna = await create("Anna", "anna");
  });
  afterAll(async () => {
    await cleanUp();
    vi.restoreAllMocks();
    await prisma.$disconnect();
  });

  it("reviews without saving, then saves each page for its own person", async () => {
    const file = batch(ELEK, ANNA, NEW);
    const review = await reviewPayslipBatch(file, deps);
    expect(review.month).toBe(MONTH);
    expect(review.items).toMatchObject([
      { pages: [1], memberId: ids.elek, reasons: [], selected: true },
      { pages: [2], memberId: ids.anna, reasons: [], selected: true },
      { pages: [3], memberId: null, reasons: ["no_match"], selected: false },
    ]);
    expect(await saved(ids.elek)).toEqual([]);
    expect(files.size).toBe(0);

    const results = await run(file, [
      { pages: [1], month: MONTH, memberId: ids.elek, replace: false },
      { pages: [2], month: MONTH, memberId: ids.anna, replace: false },
    ]);
    expect(results).toMatchObject([
      { name: "Batchteszt Elek", status: "uploaded", leaveReconciliation: { status: "updated" } },
      { name: "Batchteszt Anna", status: "uploaded", leaveReconciliation: { status: "updated" } },
    ]);
    const [anna] = await saved(ids.anna);
    expect(anna!.document.originalFilename).toBe("Batchteszt Anna - bérjegyzék 2022-06.pdf");
    const stored = files.get(anna!.document.storageKey)!;
    expect(readPrintedPayslip(1, await extractPdfTextItems(new Uint8Array(stored)))).toMatchObject(
      ANNA,
    );

    const again = await reviewPayslipBatch(file, deps);
    expect(again.items[0]).toMatchObject({ reasons: ["already_uploaded"], selected: false });
  });

  it("brings the leave balance along for a partial name the admin confirmed", async () => {
    const file = batch({ ...ANNA, name: "Batchteszt Anna Mária" });
    const { items } = await reviewPayslipBatch(file, deps);
    expect(items).toMatchObject([
      { memberId: ids.anna, reasons: ["partial_name"], selected: false },
    ]);
    expect(
      await run(file, [{ pages: [1], month: MONTH, memberId: ids.anna, replace: false }]),
    ).toMatchObject([{ status: "uploaded", leaveReconciliation: { status: "updated" } }]);
    const allowance = await prisma.leaveAllowance.findFirst({ where: { memberId: ids.anna } });
    expect(allowance).toMatchObject({ year: 2022, halfDays: 66 });
  });

  it("knows a renamed person by the tax identifier on their earlier payslip", async () => {
    const earlier = pdfFile(buildSyntheticPayslipPdf({ ...ANNA, header: "2022. május" }));
    await uploadPayslip(
      {
        ...{ employeeMemberId: ids.anna, periodStart: new Date("2022-05-01") },
        ...{ actorMemberId: ids.admin, file: earlier },
      },
      { storage, now },
    );
    const { items } = await reviewPayslipBatch(batch({ ...ANNA, name: "Másnév Petra" }), deps);
    expect(items).toMatchObject([{ memberId: ids.anna, reasons: ["name_changed"] }]);
  });

  it("replaces a payslip only when that was confirmed", async () => {
    const file = batch(ELEK);
    const decision = { pages: [1], month: MONTH, memberId: ids.elek };
    await run(file, [{ ...decision, replace: false }]);
    const [first] = await saved(ids.elek);

    expect(await run(file, [{ ...decision, replace: false }])).toMatchObject([
      { status: "failed", reason: "already_uploaded" },
    ]);
    expect((await saved(ids.elek))[0]!.documentId).toBe(first!.documentId);

    expect(await run(file, [{ ...decision, replace: true }])).toMatchObject([
      { status: "replaced" },
    ]);
    expect(await saved(ids.elek)).toHaveLength(1);
  });

  it("knows of every earlier payslip when the month of a page is left to the admin", async () => {
    await run(batch(ELEK), [{ pages: [1], month: MONTH, memberId: ids.elek, replace: false }]);
    const taken = { memberId: ids.elek, month: MONTH };
    const other = { ...ANNA, header: "2022. május" };
    expect((await reviewPayslipBatch(batch(other), deps)).uploaded).not.toContainEqual(taken);
    expect(
      (await reviewPayslipBatch(batch(other, { ...NEW, header: "-" }), deps)).uploaded,
    ).toContainEqual(taken);
  });

  it("goes on after a payslip that cannot be saved", async () => {
    await prisma.member.update({
      where: { id: ids.elek },
      data: { currentProfile: "CONTRACTOR" },
    });
    const results = await run(batch(ELEK, ANNA, NEW), [
      { pages: [1], month: MONTH, memberId: ids.elek, replace: false },
      { pages: [2], month: "2022-05", memberId: ids.anna, replace: false },
      { pages: [3], month: MONTH, memberId: ids.anna, replace: false },
    ]);
    expect(results).toMatchObject([
      { status: "failed", reason: "employee_required" },
      { status: "failed", reason: "month_differs" },
      { status: "uploaded" },
    ]);
  });

  it("adds a new employee from the given day, with the payslip and the invitation", async () => {
    const results = await run(batch(NEW), [
      { pages: [1], month: MONTH, newEmployee: newEmployee("imre"), replace: false },
    ]);
    expect(results).toMatchObject([{ status: "uploaded", invitation: "sent" }]);
    expect(sendEmail).toHaveBeenCalledOnce();
    const member = await prisma.member.findFirstOrThrow({ where: { email: `imre${DOMAIN}` } });
    expect(member).toMatchObject({ status: "INVITED", currentProfile: "EMPLOYEE" });
    expect(await saved(member.id)).toHaveLength(1);
    expect(
      await prisma.employmentSchedule.findMany({ where: { memberId: member.id } }),
    ).toMatchObject([{ preset: "FULL_40", validFrom: new Date("2022-06-01") }]);
  });

  it("keeps the new employee and the payslip when only the email fails", async () => {
    sendEmail.mockRejectedValue(new Error("smtp"));
    const results = await run(batch(NEW), [
      { pages: [1], month: MONTH, newEmployee: newEmployee("imre"), replace: false },
    ]);
    expect(results).toMatchObject([{ status: "uploaded", invitation: "not_sent" }]);
  });

  it("does not add anybody whose email address is taken", async () => {
    const results = await run(batch(NEW), [
      { pages: [1], month: MONTH, newEmployee: newEmployee("anna"), replace: false },
    ]);
    expect(results).toMatchObject([{ status: "failed", reason: "email_taken" }]);
    expect(await saved(ids.anna)).toEqual([]);
  });

  it("refuses pages that are not in the file, and pages used twice", async () => {
    const decision = { month: MONTH, memberId: ids.elek, replace: false };
    await expect(run(batch(ELEK), [{ ...decision, pages: [2] }])).rejects.toMatchObject({
      code: "invalid_pages",
    });
    await expect(
      run(batch(ELEK), [
        { ...decision, pages: [1] },
        { ...decision, pages: [1] },
      ]),
    ).rejects.toMatchObject({ code: "invalid_pages" });
    await expect(
      reviewPayslipBatch(pdfFile(Buffer.from("%PDF-1.7\nnothing")), deps),
    ).rejects.toMatchObject({ code: "unreadable" });
  });
});
