// @vitest-environment node
/** The checks of an uploaded invoice on a real Postgres. Leaves nothing behind. */
import { afterAll, describe, expect, it, vi } from "vitest";

import { payrollSettingsDefaults } from "@/src/server/attendance/payroll-settings";
import { prisma } from "@/src/server/db/client";
import { rolledBack, type Tx } from "@/src/server/search/files/db-test-support";
import type { ObjectStorage } from "@/src/server/storage";

import { saveCompanyDetails } from "@/src/server/contracts/company";
import { saveDetails, type ContractDetailsInput } from "@/src/server/contracts/details";
import {
  confirmSellerDetails,
  fillInSellerDetails,
  getCompanyInvoiceDetails,
  getInvoiceParties,
  getMissingSellerDetails,
} from "@/src/server/contracts/invoice-parties";

import type { PageReading } from "@/src/server/search/files/ocr";

import { requireUnusedInvoiceNumber } from "./contractor-invoices";
import { getInvoiceChecksForAdmin } from "./invoice-review";

afterAll(() => prisma.$disconnect());

const PARTIES = `Fűtő Győző e.v. 2000 Próbafalva, Kőris utca 2. 20000002-1-13
Példa Fővállalkozó Kft. 1000 Mintaváros, Fő út 1. 10000001-2-41`;

const ITEMS = `Kelt: 2019.03.05. Teljesítés: 2019.02.28.
Szoftverfejlesztés 10 óra 70 000 Ft
Nettó 700 000 Ft`;

const COMPANY = {
  name: "Példa Fővállalkozó Kft.",
  address: "1000 Mintaváros, Fő út 1.",
  taxNumber: "10000001-2-41",
};
const OUR_DETAILS = {
  "company.legalName": COMPANY.name,
  "company.seat": COMPANY.address,
  "company.taxNumber": COMPANY.taxNumber,
};
const SELLER = {
  name: "Fűtő Győző e.v.",
  address: "2000 Próbafalva, Kőris utca 2.",
  taxNumber: "20000002-1-13",
};

const storage = () =>
  ({ getObject: async () => ({ body: Buffer.from("%PDF-") }) }) as unknown as ObjectStorage;
const reading = (text: string, scannedPages: number[] = []) => ({
  storage,
  extract: async () => ({ status: "read" as const, text, scannedPages }),
});

async function addContractor(tx: Tx, name: string) {
  return tx.member.create({
    data: {
      email: `${name.toLowerCase()}@invoice-checks.example.com`,
      firstName: name,
      lastName: "Teszt",
      displayName: name,
      currentProfile: "CONTRACTOR",
      timezone: "Europe/Budapest",
      locale: "hu-HU",
      status: "ACTIVE",
    },
  });
}

async function addInvoice(tx: Tx, memberId: string, month: string, invoiceNumber: string) {
  const periodStart = new Date(`${month}-01T00:00:00.000Z`);
  const periodEnd = new Date(`${month}-28T00:00:00.000Z`);
  const timesheet = await tx.timesheet.create({
    data: {
      contractorMemberId: memberId,
      periodStart,
      periodEnd,
      currencyCode: "HUF",
      status: "INVOICED",
    },
  });
  const revision = await tx.timesheetRevision.create({
    data: {
      timesheetId: timesheet.id,
      revisionNumber: 1,
      status: "INVOICED",
      currencyCode: "HUF",
      totalMinutes: 600,
      totalAmount: "700000",
      createdByMemberId: memberId,
      submittedAt: periodEnd,
    },
  });
  const { id: projectAssignmentId, projectId } = await tx.projectAssignment.findFirstOrThrow();
  const work = { memberId, projectId, projectAssignmentId, localDate: periodStart };
  const entry = await tx.timeEntry.create({
    data: { ...work, timezone: "Europe/Budapest", durationMinutes: 600, source: "FORM" },
  });
  await tx.timesheetSnapshotLine.create({
    data: {
      ...work,
      timesheetRevisionId: revision.id,
      sourceTimeEntryId: entry.id,
      description: "",
      durationMinutes: 600,
      rateSource: "PROJECT_OVERRIDE",
      hourlyRate: "70000",
      currencyCode: "HUF",
      lineAmount: "700000",
    },
  });
  const document = await tx.document.create({
    data: {
      type: "CONTRACTOR_INVOICE",
      status: "AVAILABLE",
      ownerMemberId: memberId,
      uploadedByMemberId: memberId,
      storageBucket: "test",
      storageKey: `test/invoice-checks/${memberId}/${month}`,
      originalFilename: "invoice.pdf",
      contentType: "application/pdf",
      byteSize: 1n,
    },
  });
  return tx.contractorInvoice.create({
    data: {
      timesheetId: timesheet.id,
      timesheetRevisionId: revision.id,
      documentId: document.id,
      role: "ORIGINAL",
      invoiceNumber,
      declaredAmount: "700000",
      currencyCode: "HUF",
      uploadedByMemberId: memberId,
    },
  });
}

describe.runIf(process.env.RUN_DB_TESTS === "1")("the checks of an uploaded invoice", () => {
  it("compares the PDF with the parties, the revision and every other invoice", async () => {
    await rolledBack(async (tx) => {
      const member = await addContractor(tx, "Győző");
      const other = await addContractor(tx, "Hajnalka");
      const company = {
        legalName: "Példa Fővállalkozó Kft.",
        seat: "1000 Mintaváros, Fő út 1.",
        taxNumber: "10000001-2-41",
      };
      await tx.companyProfile.upsert({
        where: { id: "system" },
        create: company,
        update: company,
      });
      await tx.contractorProfile.create({
        data: {
          memberId: member.id,
          businessName: "Fűtő Győző e.v.",
          seat: "2000 Próbafalva, Kőris utca 2.",
          taxNumber: "20000002-1-13",
        },
      });
      await addInvoice(tx, member.id, "2019-01", "ic-2019 / 1");
      await addInvoice(tx, other.id, "2019-01", "IC-2019/1");
      const invoice = await addInvoice(tx, member.id, "2019-02", "IC-2019/1");
      const read = (text: string) =>
        getInvoiceChecksForAdmin(invoice.id, { db: tx, ...reading(text) });

      const good = await read(`${PARTIES}\nIC-2019/1\n${ITEMS}`);
      const found = { name: "found", address: "found", taxNumber: "found" };
      expect(good?.text).toEqual({
        buyer: found,
        seller: found,
        invoiceNumber: "found",
        amount: "found",
        issueDate: "found",
        performanceDate: "found",
        service: "found",
        hours: "found",
        hourlyRate: "found",
        isLumpSum: false,
      });
      expect(good?.sameNumber).toHaveLength(2);
      expect(good?.sameNumber).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            contractorName: "Győző",
            periodStart: "2019-01-01",
            sameContractor: true,
          }),
          expect.objectContaining({ contractorName: "Hajnalka", sameContractor: false }),
        ]),
      );

      expect((await read(`${PARTIES}\nIC-2019/1\nNettó 900 000 Ft`))?.text?.amount).toBe("missing");
      expect(
        (await read(`${PARTIES}\nIC-2019/1\nSzoftverfejlesztés 1 db 700 000 Ft`))?.text,
      ).toMatchObject({ hours: "missing", hourlyRate: "missing", isLumpSum: true });
      expect((await read("  \n"))?.text).toBeNull();
    });
  });

  it("reads a scanned invoice, and only when its own text does not answer everything", async () => {
    await rolledBack(async (tx) => {
      const member = await addContractor(tx, "Győző");
      const { id } = await addInvoice(tx, member.id, "2019-01", "IC-2019/1");
      await saveCompanyDetails(OUR_DETAILS, { actorMemberId: member.id }, { tx });
      await fillInSellerDetails(
        { memberId: member.id, values: SELLER },
        { actorMemberId: member.id },
        { tx },
      );
      const invoice = `${PARTIES}\nIC-2019/1\n${ITEMS}`;
      let count = 0;
      const ocr = (seen: { text: string; failed: boolean }) => ({
        readPhoto: async () => seen,
        readPages: async () => {
          count += 1;
          return seen;
        },
      });
      const check = (text: string, pages: number[], reader: ReturnType<typeof ocr> | null) =>
        getInvoiceChecksForAdmin(id, { db: tx, ...reading(text, pages), ocr: reader });

      expect(await check(invoice, [2], ocr({ text: "", failed: false }))).toMatchObject({
        pictures: "none",
        text: { amount: "found" },
      });
      expect(count).toBe(0);

      expect(await check("", [1], null)).toMatchObject({ pictures: "unread", text: null });
      expect(await check("1. oldal", [1], ocr({ text: "", failed: true }))).toMatchObject({
        pictures: "unread",
        text: { amount: "missing" },
      });

      const good = ocr({ text: invoice, failed: false });
      for (const pictures of ["read", "read"]) {
        expect(await check("1. oldal", [1], good)).toMatchObject({
          pictures,
          text: { buyer: { name: "found" }, invoiceNumber: "found", amount: "found" },
        });
      }
      // The failed reading was tried again; the good one was remembered.
      expect(count).toBe(2);

      // What one way of reading loses, the other may find.
      const second = await addInvoice(tx, member.id, "2019-02", "IC-2019/1");
      const readPages = vi.fn(async (_bytes: unknown, _pages: unknown, reading?: PageReading) => ({
        text: reading?.layout === "form" ? `IC-2019/1 ${ITEMS}` : PARTIES,
        failed: false,
      }));
      expect(
        await getInvoiceChecksForAdmin(second.id, {
          db: tx,
          ...reading("", [1]),
          ocr: { readPhoto: good.readPhoto, readPages },
        }),
      ).toMatchObject({ pictures: "read", text: { seller: { name: "found" }, amount: "found" } });
      expect(readPages.mock.calls.map(([, , reading]) => reading?.layout)).toEqual(["form", "any"]);
    });
  });

  it("asks a contractor once for their details, and an admin to look at them", async () => {
    await rolledBack(async (tx) => {
      const member = await addContractor(tx, "Győző");
      const admin = await addContractor(tx, "Hajnalka");
      const fill = (values: Partial<typeof SELLER>) =>
        fillInSellerDetails({ memberId: member.id, values }, { actorMemberId: member.id }, { tx });
      const parties = () => getInvoiceParties(member.id, tx);

      await tx.contractorProfile.create({
        data: {
          memberId: member.id,
          seat: "3000 Máshol, Kis utca 5.",
          updatedByMemberId: admin.id,
        },
      });
      expect(await getMissingSellerDetails(member.id, tx)).toEqual(["name", "taxNumber"]);
      expect((await parties()).sellerIsUnconfirmed).toBe(false);
      await expect(fill({ name: SELLER.name })).rejects.toThrow("invalid_field");
      await expect(fill({ ...SELLER, taxNumber: "nincs" })).rejects.toThrow("invalid_field");

      // The address an admin has entered stays.
      await fill(SELLER);
      const filled = { ...SELLER, address: "3000 Máshol, Kis utca 5." };
      expect(await parties()).toMatchObject({ seller: filled, sellerIsUnconfirmed: true });
      expect(await getMissingSellerDetails(member.id, tx)).toEqual([]);

      await fill({ name: "Más Név Bt.", address: "4000 Sehol", taxNumber: "99999999-1-11" });
      expect((await parties()).seller).toEqual(filled);

      // An admin who only adds a contact for an order has not looked at these.
      const project = await tx.project.findFirstOrThrow({ select: { id: true } });
      const save = (fields: ContractDetailsInput) =>
        saveDetails(
          { kind: "order", memberId: member.id, projectId: project.id },
          fields,
          { actorMemberId: admin.id },
          { tx },
        );
      await save({ "contractor.contactName": "Kapcsolat Tartó" });
      expect((await parties()).sellerIsUnconfirmed).toBe(true);

      await confirmSellerDetails(member.id, { actorMemberId: admin.id }, { tx });
      expect(await parties()).toMatchObject({ seller: filled, sellerIsUnconfirmed: false });

      const logs = await tx.auditLog.findMany({ where: { targetId: member.id } });
      expect(logs.map((log) => log.action).sort()).toEqual([
        "contractor_profile.confirmed",
        "contractor_profile.updated",
        "contractor_profile.updated",
      ]);
      expect(JSON.stringify(logs)).not.toContain(SELLER.taxNumber);
    });
  });

  it("takes our company's name from the attendance record until it is saved", async () => {
    await rolledBack(async (tx) => {
      const { id: actorMemberId } = await addContractor(tx, "Győző");
      await tx.companyProfile.deleteMany();
      const { employerName } = await tx.payrollSettings.upsert({
        where: { id: "system" },
        create: { ...payrollSettingsDefaults, employerName: "Bérszámfejtett Kft." },
        update: { employerName: "Bérszámfejtett Kft." },
      });
      expect(await getCompanyInvoiceDetails(tx)).toEqual({
        name: employerName,
        address: null,
        taxNumber: null,
      });

      await saveCompanyDetails(OUR_DETAILS, { actorMemberId }, { tx });
      expect(await getCompanyInvoiceDetails(tx)).toEqual(COMPANY);
    });
  });

  it("refuses a number its issuer already used, and only then", async () => {
    await rolledBack(async (tx) => {
      const member = await addContractor(tx, "Győző");
      const other = await addContractor(tx, "Hajnalka");
      const { id } = await addInvoice(tx, member.id, "2019-01", "IC-2019/1");
      const use = (memberId: string, invoiceNumber: string) =>
        requireUnusedInvoiceNumber(tx, { memberId, invoiceNumber });

      await expect(use(member.id, "ic–2019/1 ")).rejects.toThrow(
        "Invoice number was already used.",
      );
      await expect(use(member.id, "IC-2019/2")).resolves.toBeUndefined();
      await expect(use(other.id, "IC-2019/1")).resolves.toBeUndefined();

      // A rejected invoice was still issued, so its number stays taken.
      await tx.contractorInvoice.update({ where: { id }, data: { status: "REJECTED" } });
      await expect(use(member.id, "IC-2019/1")).rejects.toThrow("Invoice number was already used.");
      await tx.contractorInvoice.update({ where: { id }, data: { status: "DELETED" } });
      await expect(use(member.id, "IC-2019/1")).resolves.toBeUndefined();
    });
  });
});
