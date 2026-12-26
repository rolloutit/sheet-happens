// @vitest-environment node
/** The life of an order on a real Postgres. Runs with `pnpm test:db` and leaves nothing behind. */
import { afterAll, describe, expect, it, vi } from "vitest";

import { listGaps } from "@/src/lib/contracts";
import { changePay } from "@/src/server/client-billing";
import { prisma } from "@/src/server/db/client";
import type { ObjectStorage } from "@/src/server/storage";
import { anonymizeContracts } from "@/src/server/users/anonymize-contracts";

import type { ContractTx } from "./db";
import { getCompanyDetails, saveCompanyDetails } from "./company";
import { getDetailsForm, saveDetails, type ContractDetailsInput } from "./details";
import {
  createNextVersion,
  finishContract,
  getContractForEditing,
  keepProjectTerms,
  saveContractDraft,
  withdrawContract,
} from "./documents";
import { createContractFile } from "./files";
import { createOrder, getDetailsForAssignment, listOrderStatusForAdmin } from "./orders";
import { createSignedCopyReadUrl, removeSignedCopy, uploadSignedCopy } from "./signed-copies";
import { orderDetails, wordText } from "./test-support";

const TODAY = "2026-07-01";
const CLIENT_RATE = "7777.77";
const PDF = Buffer.from("%PDF-1.7 signed");

afterAll(() => prisma.$disconnect());

/** A contractor on one project, paid 30 EUR from January and 35 from July. */
async function withContractor(work: (world: World) => Promise<void>) {
  const done = new Error("Nothing of this stays in the database.");
  await expect(
    prisma.$transaction(
      async (tx) => {
        await work(await createWorld(tx));
        throw done;
      },
      { timeout: 60_000 },
    ),
  ).rejects.toBe(done);
}

type World = Awaited<ReturnType<typeof createWorld>>;

async function createWorld(tx: ContractTx) {
  const admin = await tx.member.findFirstOrThrow({ where: { role: "ADMIN" } });
  const member = await tx.member.create({
    data: {
      email: "gyozo.futo@example.com",
      firstName: "Győző",
      lastName: "Fűtő",
      displayName: "Fűtő Győző",
      currentProfile: "CONTRACTOR",
      timezone: "Europe/Budapest",
      locale: "hu-HU",
      status: "ACTIVE",
    },
  });
  const createdByMemberId = admin.id;
  const project = await tx.project.create({
    data: {
      name: "Contract test",
      slug: "contract-test",
      createdByMemberId,
      updatedByMemberId: admin.id,
    },
  });
  const day = (value: string) => new Date(value);
  const assignment = await tx.projectAssignment.create({
    data: { memberId: member.id, projectId: project.id, validFrom: day("2026-01-01") },
  });
  await tx.memberDefaultRatePeriod.createMany({
    data: [
      { validFrom: day("2026-01-01"), validTo: day("2026-07-01"), hourlyRate: "30" },
      { validFrom: day("2026-07-01"), hourlyRate: "35" },
    ].map((period) => ({ ...period, memberId: member.id, currencyCode: "EUR", createdByMemberId })),
  });
  await tx.clientRatePeriod.create({
    data: {
      projectAssignmentId: assignment.id,
      validFrom: day("2026-01-01"),
      hourlyRate: CLIENT_RATE,
      currencyCode: "EUR",
      createdByMemberId,
    },
  });

  const files = new Map<string, Buffer>();
  const storage = {
    putObject: async ({ key, body }: { key: string; body: Buffer }) => {
      files.set(key, body);
      return { bucket: "test", key };
    },
    deleteObject: async ({ key }: { key: string }) => void files.delete(key),
    getSignedReadUrl: async ({ key }: { key: string }) => `signed:${key}`,
  } as unknown as ObjectStorage;
  const actor = { actorMemberId: admin.id };
  const deps = { tx, storage, now: day(TODAY) };
  const scope = { kind: "order" as const, memberId: member.id, projectId: project.id };
  const target = { assignmentId: assignment.id, effectiveFrom: "2026-07-01" };

  return {
    ...{ tx, actor, deps, scope, target, files, memberId: member.id, assignmentId: assignment.id },
    fillDetails: () => saveDetails(scope, orderDetails as ContractDetailsInput, actor, deps),
    create: (effectiveFrom = target.effectiveFrom) =>
      createOrder({ ...target, effectiveFrom, today: TODAY }, actor, deps),
    finish: async (documentId: string) => {
      const { revision } = await getContractForEditing(documentId, deps);
      await finishContract({ documentId, revision }, actor, deps);
    },
    rows: async () =>
      (await listOrderStatusForAdmin(TODAY, deps)).filter((row) => row.memberId === member.id),
    raise: async (hourlyRate: string, validFrom: string) =>
      changePay(
        {
          ...{ memberId: member.id, projectAssignmentId: null, client: null },
          internal: { validFrom, hourlyRate, currencyCode: "EUR" },
        },
        actor,
        {
          db: {
            $transaction: (run: (inner: ContractTx) => Promise<unknown>) => run(tx),
          } as unknown as typeof prisma,
        },
      ),
  };
}

const runs = describe.runIf(process.env.RUN_DB_TESTS === "1");

runs("subcontractor orders", () => {
  it("ask for each detail once and only once", () =>
    withContractor(async ({ tx, scope, fillDetails, deps, actor }) => {
      const before = await getDetailsForm(tx, scope);
      expect(before.missing).toContain("contractor.taxNumber");
      expect(before.suggestions["contractor.contactEmail"]).toBe("gyozo.futo@example.com");

      await saveDetails(
        scope,
        { "contractor.seat": " Itt ", "contractor.taxNumber": "  " },
        actor,
        deps,
      );
      const partly = await getDetailsForm(tx, scope);
      expect(partly.details["contractor.seat"]).toBe("Itt");
      // Left blank, so it is still an open question.
      expect(partly.missing).toContain("contractor.taxNumber");

      await fillDetails();
      expect((await getDetailsForm(tx, scope)).missing).toEqual([]);

      const logged = await tx.auditLog.findMany({
        where: { action: "contractor_profile.updated" },
      });
      expect(JSON.stringify(logged)).toContain("taxNumber");
      expect(JSON.stringify(logged)).not.toContain(orderDetails["contractor.taxNumber"]);
    }));

  it("offer the business the contractor is paired with in QUiCK", () =>
    withContractor(async ({ tx, scope, memberId, deps, actor }) => {
      const results = [
        {
          ...{ id: 901, name: "Fűtő Győző e.v.", tax_number: "00000002133" },
          ...{ zip_code: "2000", city: "Próbafalva", address: "Kőris utca 2." },
        },
        { id: 902, name: "Megbízó Zrt.", is_customer: true, is_vendor: false },
      ];
      const env = { QUICK_API_TOKEN: "test" };
      const answer = vi.fn(async () => Response.json({ next: null, results }));
      const offered = async (quickFetch: typeof fetch = answer) => {
        const form = await getDetailsForm(tx, scope, { quick: { env, fetch: quickFetch } });
        const { "contractor.businessName": name, "contractor.seat": seat } = form.suggestions;
        return [name, seat, form.suggestions["contractor.taxNumber"], form.quickPartner];
      };
      const nothing = [undefined, undefined, undefined, null];

      expect(await offered()).toEqual(nothing);
      expect(answer).not.toHaveBeenCalled();

      const pairing = { partnerId: 901, partnerName: "Régi név" };
      await tx.quickMemberPairing.create({ data: { memberId, ...pairing } });
      expect(await offered()).toEqual([
        ...["Fűtő Győző e.v.", "2000 Próbafalva, Kőris utca 2.", "00000002-1-33"],
        "Fűtő Győző e.v.",
      ]);
      // While QUiCK is down there is still the name kept with the pairing.
      expect(await offered(async () => new Response("", { status: 503 }))).toEqual([
        ...["Régi név", undefined, undefined],
        "Régi név",
      ]);

      // What is known already is not asked for, and neither is QUiCK.
      await saveDetails(
        scope,
        {
          "contractor.businessName": "Saját név",
          "contractor.seat": "Saját cím",
          "contractor.taxNumber": "00000009-0-00",
        },
        actor,
        deps,
      );
      answer.mockClear();
      expect(await offered()).toEqual(nothing);
      expect(answer).not.toHaveBeenCalled();

      await tx.contractorProfile.deleteMany({ where: { memberId } });
      await tx.quickMemberPairing.update({ where: { memberId }, data: { partnerId: 902 } });
      expect(await offered()).toEqual(nothing);
    }));

  it("take our company from the settings", () =>
    withContractor(async ({ tx, scope, deps, actor }) => {
      await tx.companyProfile.deleteMany();
      const before = await getDetailsForm(tx, scope);
      expect(before.suggestions["company.signingPlace"]).toBeTruthy();
      const ours = {
        "company.legalName": "Példa Fővállalkozó Kft.",
        "company.seat": "1000 Mintaváros, Fő út 1.",
        "company.taxNumber": "00000001-0-00",
        "company.contactName": "Kapcsolat Tartó",
        "company.signingPlace": "Mintaváros",
      };
      await expect(
        saveCompanyDetails({ ...ours, "company.seat": " " }, actor, deps),
      ).rejects.toThrow("invalid_field");
      await expect(
        saveCompanyDetails({ ...ours, "company.contactEmail": "nobody" }, actor, deps),
      ).rejects.toThrow("invalid_field");

      await saveCompanyDetails({ ...ours, "company.representativeName": "" }, actor, deps);
      const { details, missing } = await getDetailsForm(tx, scope);
      expect(details).toMatchObject(ours);
      await expect(saveDetails(scope, { "company.taxNumber": "" }, actor, deps)).rejects.toThrow(
        "invalid_field",
      );
      // Left blank there, so an order still asks for it.
      expect(missing).toContain("company.representativeName");
      expect(await getCompanyDetails(tx)).toMatchObject(ours);
    }));

  it("go from missing to signed, and a second click makes no second one", () =>
    withContractor(async (world) => {
      expect((await world.rows()).map((row) => row.state)).toEqual(["missing"]);
      const { id } = await world.create();
      expect(await world.create()).toEqual({ id });
      expect((await world.rows())[0]!.state).toBe("draft");

      const draft = await getContractForEditing(id, world.deps);
      expect(listGaps(draft.content.hu!).length).toBeGreaterThan(0);
      await expect(world.finish(id)).rejects.toThrow("gaps_left");
      await expect(
        createContractFile(
          { documentId: id, language: "hu", format: "docx" },
          world.actor,
          world.deps,
        ),
      ).rejects.toThrow("wrong_status");

      // The details given later reach the draft that was waiting for them.
      await world.fillDetails();
      await world.finish(id);
      expect((await world.rows())[0]!.state).toBe("unsigned");

      const upload = (amountConfirmed: boolean, bytes = PDF) =>
        uploadSignedCopy(
          { target: { documentId: id }, file: { bytes }, amountConfirmed, today: TODAY },
          world.actor,
          world.deps,
        );
      await expect(upload(false)).rejects.toThrow("not_confirmed");
      await expect(upload(true, Buffer.from("PK word"))).rejects.toThrow("file_type");
      await upload(true);
      expect((await world.rows())[0]!.state).toBe("signed");
      expect(await createSignedCopyReadUrl(id, world.actor, world.deps)).toContain("contracts/");

      await removeSignedCopy(id, world.actor, world.deps);
      expect(world.files.size).toBe(0);
      expect((await world.rows())[0]!.state).toBe("unsigned");
    }));

  it("take an order made elsewhere, and let go of it when the file was wrong", () =>
    withContractor(async (world) => {
      const { id } = await uploadSignedCopy(
        { target: world.target, file: { bytes: PDF }, amountConfirmed: true, today: TODAY },
        world.actor,
        world.deps,
      );
      const [row] = await world.rows();
      expect(row).toMatchObject({ state: "signed", document: { hasText: false } });
      await expect(getContractForEditing(id, world.deps)).rejects.toThrow("not_found");
      await removeSignedCopy(id, world.actor, world.deps);
      expect((await world.rows())[0]!.state).toBe("missing");
    }));

  it("never contain what the client pays, in either language or format", () =>
    withContractor(async (world) => {
      await world.fillDetails();
      const { id } = await world.create();
      await world.finish(id);

      for (const language of ["hu", "en"] as const) {
        const word = await createContractFile(
          { documentId: id, language, format: "docx" },
          world.actor,
          world.deps,
        );
        expect(wordText(word.bytes)).toMatch(/35\s?EUR/);
        expect(wordText(word.bytes)).not.toMatch(/7[\s.,\u00a0\u202f]?777/);

        await createContractFile({ documentId: id, language, format: "pdf" }, world.actor, {
          ...world.deps,
          renderPdf: async ({ data }) => {
            expect(JSON.stringify(data)).toMatch(/35\s?EUR/);
            expect(JSON.stringify(data)).not.toMatch(/7[\s.,\u00a0\u202f]?777/);
            return PDF;
          },
        });
      }
    }));

  it("follow the pay while a draft and stay as printed afterwards", () =>
    withContractor(async (world) => {
      await world.fillDetails();
      const { id } = await world.create();
      const setPay = (hourlyRate: string) =>
        world.tx.memberDefaultRatePeriod.updateMany({
          where: { memberId: world.memberId, validFrom: new Date("2026-07-01") },
          data: { hourlyRate },
        });

      await setPay("36");
      expect((await getContractForEditing(id, world.deps)).values).toMatchObject({
        fee: { amount: "36" },
        previousFee: { amount: "30" },
      });
      await world.finish(id);
      await setPay("37");
      expect((await getContractForEditing(id, world.deps)).values.fee?.amount).toBe("36");
      expect((await world.rows())[0]!.amountDiffers).toBe(true);

      // The next version is about the pay of today, and the finished one is void once it is done.
      const next = await createNextVersion(
        { documentId: id, today: TODAY },
        world.actor,
        world.deps,
      );
      expect((await getContractForEditing(next.id, world.deps)).values.fee?.amount).toBe("37");
      await world.finish(next.id);
      const [row] = await world.rows();
      expect(row!.history.map(({ version, status }) => [version, status])).toEqual([
        [2, "DOWNLOADED"],
        [1, "VOID"],
      ]);
      expect(row!.amountDiffers).toBe(false);
    }));

  it("start from the last one when the pay changes again", () =>
    withContractor(async (world) => {
      await world.fillDetails();
      const { id } = await world.create();
      const first = await getContractForEditing(id, world.deps);
      const edited = JSON.parse(
        JSON.stringify(first.content.hu).replace("Webes felület fejlesztése", "Kézzel írt feladat"),
      );
      const { revision } = await saveContractDraft(
        {
          documentId: id,
          revision: first.revision,
          content: { ...first.content, hu: edited },
          issuedOn: "2026-06-20",
          checkLanguage: "en",
        },
        world.deps,
      );
      await finishContract({ documentId: id, revision }, world.actor, world.deps);

      await world.raise("40", "2026-10-01");
      const rows = await world.rows();
      expect(rows.map((row) => [row.effectiveFrom, row.isCurrent, row.state])).toEqual([
        ["2026-07-01", true, "unsigned"],
        ["2026-10-01", false, "missing"],
      ]);
      const next = await world.create("2026-10-01");
      const order = await getContractForEditing(next.id, world.deps);
      expect(JSON.stringify(order.content.hu)).toContain("Kézzel írt feladat");
      expect(order.values).toMatchObject({
        fee: { amount: "40" },
        previousFee: { amount: "35" },
        effectiveFrom: "2026-10-01",
      });
      expect(order.form.missing).toEqual([]);
    }));

  it("keep an edited project text for the next person, and nothing else of it", () =>
    withContractor(async (world) => {
      await world.fillDetails();
      const { id } = await world.create();
      const { content, revision } = await getContractForEditing(id, world.deps);
      const hu = JSON.parse(
        JSON.stringify(content.hu).replace("Webes felület fejlesztése", "Átírt feladat"),
      );
      await saveContractDraft(
        {
          ...{ documentId: id, revision, issuedOn: TODAY, checkLanguage: null },
          content: { hu, en: content.en },
        },
        world.deps,
      );
      const before = await getDetailsForAssignment(world.assignmentId, world.deps);
      await keepProjectTerms(id, world.actor, world.deps);
      const after = await getDetailsForAssignment(world.assignmentId, world.deps);
      expect(after.details).toEqual({ ...before.details, "project.taskHu": "Átírt feladat" });
    }));

  it("refuse a save from an older copy, and one without the linked amount", () =>
    withContractor(async (world) => {
      const { id } = await world.create();
      const { content, revision } = await getContractForEditing(id, world.deps);
      const save = (hu: unknown = content.hu) =>
        saveContractDraft(
          {
            ...{ documentId: id, revision, issuedOn: TODAY, checkLanguage: null },
            content: { hu, en: content.en },
          },
          world.deps,
        );
      const noFee = JSON.parse(
        JSON.stringify(content.hu).replace(
          '{"type":"value","key":"fee"}',
          '{"type":"text","text":"99"}',
        ),
      );
      await expect(save(noFee)).rejects.toThrow("value_missing");
      await save();
      await expect(save()).rejects.toThrow("conflict");
    }));

  it("ask for a reload when the rates give the pay an earlier one, or take it away", () =>
    withContractor(async (world) => {
      const { id } = await world.create();
      const { content, revision } = await getContractForEditing(id, world.deps);
      await world.tx.memberDefaultRatePeriod.deleteMany({
        where: { memberId: world.memberId, validFrom: new Date("2026-01-01") },
      });
      const edit = { documentId: id, issuedOn: TODAY, checkLanguage: null };
      await expect(saveContractDraft({ ...edit, revision, content }, world.deps)).rejects.toThrow(
        "conflict",
      );
      const fresh = await getContractForEditing(id, world.deps);
      await saveContractDraft({ ...edit, ...fresh, checkLanguage: null }, world.deps);
    }));

  it("take a long list, but none that could not be opened again", () =>
    withContractor(async (world) => {
      const services = (count: number) =>
        saveDetails(
          world.scope,
          { "project.servicesEn": "x\n".repeat(count) },
          world.actor,
          world.deps,
        );
      await expect(services(101)).rejects.toThrow("invalid_field");
      await services(100);
      const { id } = await world.create();
      await getContractForEditing(id, world.deps);
    }));

  it("stay within reach when the work is over", () =>
    withContractor(async (world) => {
      await world.fillDetails();
      const { id } = await world.create();
      await world.finish(id);
      const close = { active: false, validTo: new Date("2026-07-31") };
      await world.tx.projectAssignment.update({ where: { id: world.assignmentId }, data: close });

      const [row, ...others] = await world.rows();
      expect(others).toEqual([]);
      expect(row).toMatchObject({ ended: true, state: "unsigned", amount: "35" });
      await uploadSignedCopy(
        { target: { documentId: id }, file: { bytes: PDF }, amountConfirmed: true, today: TODAY },
        world.actor,
        world.deps,
      );
      await world.tx.member.update({
        where: { id: world.memberId },
        data: { deletedAt: new Date(), currentProfile: "EMPLOYEE" },
      });
      expect((await world.rows()).map((each) => [each.ended, each.state])).toEqual([
        [true, "signed"],
      ]);
    }));

  it("are not listed for ended work that has none", () =>
    withContractor(async (world) => {
      await world.tx.projectAssignment.update({
        where: { id: world.assignmentId },
        data: { active: false },
      });
      expect(await world.rows()).toEqual([]);
    }));

  it("can be withdrawn until they are signed", () =>
    withContractor(async (world) => {
      await world.fillDetails();
      const draft = await world.create();
      expect(await withdrawContract(draft.id, world.actor, world.deps)).toEqual({ removed: true });
      const { id } = await world.create();
      await world.finish(id);
      expect(await withdrawContract(id, world.actor, world.deps)).toEqual({ removed: false });
      expect((await world.rows())[0]!.state).toBe("missing");
      await expect(withdrawContract(id, world.actor, world.deps)).rejects.toThrow("wrong_status");
    }));

  it("lose the drafts and the business data on anonymization, and keep the finished ones", () =>
    withContractor(async (world) => {
      await world.fillDetails();
      const finished = await world.create();
      await world.finish(finished.id);
      await world.raise("40", "2026-10-01");
      await world.create("2026-10-01");

      await anonymizeContracts(world.tx, world.memberId);
      expect(await world.tx.contractorProfile.count({ where: { memberId: world.memberId } })).toBe(
        0,
      );
      const left = await world.tx.contractDocument.findMany({
        where: { memberId: world.memberId },
      });
      expect(left.map(({ id }) => id)).toEqual([finished.id]);
    }));
});
