// @vitest-environment node
/** The papers that end an employment, on a real Postgres. Runs with `pnpm test:db`. */
import { afterAll, describe, expect, it } from "vitest";

import { listGaps, type TerminationInput } from "@/src/lib/contracts";
import { prisma } from "@/src/server/db/client";
import { buildSyntheticPayslipPdf } from "@/src/server/payslips/synthetic-payslip-pdf";
import type { ObjectStorage } from "@/src/server/storage";
import { anonymizeContracts } from "@/src/server/users/anonymize-contracts";

import type { ContractTx } from "./db";
import type { ContractDetailsInput } from "./details";
import {
  createNextVersion,
  finishContract,
  getContractForEditing,
  saveContractDraft,
  withdrawContract,
} from "./documents";
import { createContractFile } from "./files";
import { removeSignedCopy, uploadSignedCopy } from "./signed-copies";
import { createTermination, getTerminationForm, saveDetailsForLeaver } from "./terminations";
import {
  agreementInput,
  noticeInput,
  terminationDetails,
  terminationReason,
  wordText,
} from "./test-support";

const TODAY = "2027-01-15";

afterAll(() => prisma.$disconnect());

/** An employee since February 2024 with a payslip of December 2026. */
async function withLeaver(work: (world: World) => Promise<void>, payslipName = "Kis Elek") {
  const done = new Error("Nothing of this stays in the database.");
  await expect(
    prisma.$transaction(
      async (tx) => {
        await work(await createWorld(tx, payslipName));
        throw done;
      },
      { timeout: 60_000 },
    ),
  ).rejects.toBe(done);
}

type World = Awaited<ReturnType<typeof createWorld>>;

async function createWorld(tx: ContractTx, payslipName: string) {
  const admin = await tx.member.findFirstOrThrow({ where: { role: "ADMIN" } });
  const { id: memberId } = await tx.member.create({
    data: {
      ...{ email: "elek.kis@example.com", firstName: "Elek", lastName: "Kis" },
      ...{ displayName: "Elek Kis", currentProfile: "EMPLOYEE", status: "ACTIVE" },
      ...{ timezone: "Europe/Budapest", locale: "hu-HU" },
      employmentSchedules: {
        create: {
          validFrom: new Date("2024-02-01"),
          preset: "FULL_40",
          createdByMemberId: admin.id,
        },
      },
    },
  });
  await tx.payslip.create({
    data: {
      periodStart: new Date("2026-12-01"),
      periodEnd: new Date("2026-12-31"),
      status: "AVAILABLE",
      employee: { connect: { id: memberId } },
      document: {
        create: {
          ...{ type: "PAYSLIP", status: "AVAILABLE", ownerMemberId: memberId },
          ...{ originalFilename: "payslip.pdf", contentType: "application/pdf", byteSize: 1n },
          ...{ storageBucket: "test", storageKey: `payslip-${memberId}` },
          uploadedByMemberId: admin.id,
        },
      },
    },
  });
  const storage = {
    putObject: async ({ key }: { key: string }) => ({ bucket: "test", key }),
    deleteObject: async () => undefined,
    getObject: async () => ({
      body: buildSyntheticPayslipPdf({
        ...{ name: payslipName, header: "2026. december", taxIdentifier: "8123456786" },
        ...{ address: "2000 Próbafalva, Fa utca 2.", employerSeat: "1000 Mintaváros, Tér 1." },
      }),
    }),
  } as unknown as ObjectStorage;
  const actor = { actorMemberId: admin.id };
  const deps = { tx, storage, now: new Date(TODAY) };

  return {
    ...{ tx, actor, deps, memberId },
    form: () => getTerminationForm(memberId, deps),
    create: (
      input: TerminationInput,
      change: Partial<Parameters<typeof createTermination>[0]> = {},
    ) =>
      createTermination(
        {
          ...{ memberId, input, fields: terminationDetails as ContractDetailsInput },
          ...{ lawConfirmed: true, replaces: null },
          ...change,
        },
        actor,
        deps,
      ),
    finish: async (documentId: string) => {
      const { revision } = await getContractForEditing(documentId, deps);
      await finishContract({ documentId, revision }, actor, deps);
    },
  };
}

const runs = describe.runIf(process.env.RUN_DB_TESTS === "1");

runs("the form of a termination", () => {
  it("offers what the latest payslip and the schedule say, and saves none of it", () =>
    withLeaver(async ({ form, tx, memberId }) => {
      const { details, documents, draft } = await form();
      expect(details!.payslipMonth).toBe("2026-12-01");
      expect(details!.suggestions).toMatchObject({
        "employee.legalName": "Kis Elek",
        "employee.address": "2000 Próbafalva, Fa utca 2.",
        "employee.taxIdentifier": "8123456786",
        "employee.employmentStart": "2024-02-01",
      });
      expect([documents, draft]).toEqual([[], null]);
      expect(await tx.employeeLegalProfile.count({ where: { memberId } })).toBe(0);
    }));

  it("takes nothing from a payslip with another name on it", () =>
    withLeaver(async ({ form }) => {
      const { details } = await form();
      expect(details!.payslipMonth ?? null).toBeNull();
      expect(details!.suggestions).not.toHaveProperty("employee.taxIdentifier");
    }, "Nagy Mária"));

  it("is for employees, archived ones too, and not for the anonymized", () =>
    withLeaver(async ({ form, tx, memberId }) => {
      const where = { id: memberId };
      await tx.member.update({ where, data: { deletedAt: new Date(), status: "DELETED" } });
      expect((await form()).memberName).toBe("Elek Kis");
      await tx.member.update({ where, data: { anonymizedAt: new Date() } });
      await expect(form()).rejects.toThrow("not_found");

      await tx.member.update({
        where,
        data: {
          anonymizedAt: null,
          currentProfile: "CONTRACTOR",
          employmentSchedules: { deleteMany: {} },
        },
      });
      await expect(form()).rejects.toThrow("not_an_employee");
    }));
});

runs("a termination", () => {
  it("goes from the form to a signed notice, and the form's answers go with the draft", () =>
    withLeaver(async (world) => {
      const { tx, actor, deps } = world;
      await expect(world.create(noticeInput, { lawConfirmed: false })).rejects.toThrow(
        "law_not_confirmed",
      );
      await expect(world.create({ ...noticeInput, reason: "Csak úgy." })).rejects.toThrow(
        "reason_missing",
      );
      await expect(world.create({ ...noticeInput, noticeDays: 10 })).rejects.toThrow(
        "invalid_dates",
      );
      const { id } = await world.create(noticeInput);

      const draft = await getContractForEditing(id, deps);
      expect(draft).toMatchObject({ kind: "employerNotice", languages: ["hu"], projectName: null });
      expect(draft.reference).toBe("KIS-E-FELMONDAS-20270214");
      expect(draft.values).toMatchObject({ fee: null, effectiveFrom: "2027-02-14" });
      expect(listGaps(draft.content.hu!)).toEqual([]);
      expect((await world.form()).draft).toMatchObject({ id, input: noticeInput });

      await world.finish(id);
      const stored = await tx.contractDocument.findUniqueOrThrow({ where: { id } });
      expect(stored.termination).toBeNull();
      const file = await createContractFile(
        { documentId: id, language: "hu", format: "docx" },
        actor,
        deps,
      );
      expect(wordText(file.bytes)).toContain("Emiatt a Munkavállaló munkaköre megszűnik.");

      await uploadSignedCopy(
        {
          ...{ target: { documentId: id }, file: { bytes: Buffer.from("%PDF-1.7 signed") } },
          ...{ amountConfirmed: true, today: TODAY },
        },
        actor,
        deps,
      );
      const { documents, draft: none } = await world.form();
      expect(none).toBeNull();
      expect(documents).toMatchObject([{ id, kind: "employerNotice", status: "SIGNED" }]);

      const logged = JSON.stringify(await tx.auditLog.findMany({ where: { targetId: id } }));
      expect(logged).not.toContain(terminationReason.slice(0, 20));
    }));

  it("is one draft, written again from the form and not over anybody else's work", () =>
    withLeaver(async (world) => {
      const { id } = await world.create(noticeInput);
      await expect(world.create(agreementInput)).rejects.toThrow("conflict");
      const draft = (await world.form()).draft!;
      const first = await getContractForEditing(id, world.deps);
      await saveContractDraft(
        {
          ...{ documentId: id, revision: draft.revision, issuedOn: TODAY, checkLanguage: null },
          content: { hu: first.content.hu! },
        },
        world.deps,
      );
      await expect(world.create(agreementInput, { replaces: draft })).rejects.toThrow("conflict");

      const { revision } = (await world.form()).draft!;
      const again = await world.create(agreementInput, { replaces: { id, revision } });
      expect(again).toEqual({ id });
      const rewritten = await getContractForEditing(id, world.deps);
      expect(rewritten).toMatchObject({ kind: "mutualTermination" });
      expect(rewritten.reference).toBe("KIS-E-KOZOS-MEGEGYEZES-20270228");
      expect(rewritten.values.effectiveFrom).toBe("2027-02-28");
      expect(JSON.stringify(rewritten.content.hu)).toContain("közös megegyezéssel");
    }));

  it("keeps its date when a text is saved with another one", () =>
    withLeaver(async (world) => {
      const { id } = await world.create(agreementInput);
      const { content, revision } = await getContractForEditing(id, world.deps);
      await saveContractDraft(
        {
          ...{ documentId: id, revision, issuedOn: "2027-06-01", checkLanguage: null },
          content: { hu: content.hu! },
        },
        world.deps,
      );
      expect((await getContractForEditing(id, world.deps)).values.issuedOn).toBe(TODAY);
    }));

  it("goes on in a new version, and can be withdrawn", () =>
    withLeaver(async (world) => {
      const { id } = await world.create(agreementInput);
      await world.finish(id);
      const next = await createNextVersion(
        { documentId: id, today: "2027-01-20" },
        world.actor,
        world.deps,
      );
      const version = await getContractForEditing(next.id, world.deps);
      expect(version.reference).toMatch(/-V2$/);
      expect(version.values.issuedOn).toBe(TODAY);
      expect((await world.form()).draft).toMatchObject({ id: next.id, input: null });
      expect(await withdrawContract(next.id, world.actor, world.deps)).toEqual({ removed: true });
      expect(await withdrawContract(id, world.actor, world.deps)).toEqual({ removed: false });
    }));

  it("lets the editor fill in what is missing, and nothing that is not in it", () =>
    withLeaver(async (world) => {
      const { memberId, actor, deps } = world;
      const fields = { ...terminationDetails, "employee.jobTitle": "" } as ContractDetailsInput;
      const { id } = await world.create(agreementInput, { fields });
      const gaps = async () => listGaps((await getContractForEditing(id, deps)).content.hu!);
      expect(await gaps()).toEqual(["employee.jobTitle"]);
      await expect(world.finish(id)).rejects.toThrow("gaps_left");

      const save = (typed: ContractDetailsInput) =>
        saveDetailsForLeaver({ memberId, fields: typed }, actor, deps);
      await expect(save({ "contractor.taxNumber": "1" })).rejects.toThrow("invalid_field");
      await save({ "employee.jobTitle": "raktáros" });
      expect(await gaps()).toEqual([]);
    }));

  it("has one draft, a new version of a finished paper too", () =>
    withLeaver(async (world) => {
      const { id } = await world.create(agreementInput);
      await world.finish(id);
      const draft = await world.create(noticeInput);
      const next = () =>
        createNextVersion({ documentId: id, today: TODAY }, world.actor, world.deps);
      await expect(next()).rejects.toThrow("draft_open");
      await withdrawContract(draft.id, world.actor, world.deps);
      const version = await next();
      // The same again is the draft that is there.
      expect(await next()).toEqual(version);
    }));

  it("takes the place of every other unsigned one, on whatever day and of either kind", () =>
    withLeaver(async (world) => {
      const statuses = async () =>
        Object.fromEntries(
          (await world.form()).documents.map(({ id, status }) => [id, status] as const),
        );
      const first = await world.create(agreementInput);
      await world.finish(first.id);
      const later = { ...agreementInput, lastDay: "2027-03-31", lastWorkingDay: "2027-03-31" };
      const second = await world.create(later);
      expect(await statuses()).toEqual({ [first.id]: "DOWNLOADED", [second.id]: "DRAFT" });
      await world.finish(second.id);
      expect(await statuses()).toEqual({ [first.id]: "VOID", [second.id]: "DOWNLOADED" });

      const third = await world.create(noticeInput);
      await world.finish(third.id);
      expect(await statuses()).toEqual({
        ...{ [first.id]: "VOID", [second.id]: "VOID", [third.id]: "DOWNLOADED" },
      });
    }));

  it("waits for its signature again when a wrong file is taken back", () =>
    withLeaver(async (world) => {
      const { id } = await world.create(agreementInput);
      await world.finish(id);
      await uploadSignedCopy(
        {
          ...{ target: { documentId: id }, file: { bytes: Buffer.from("%PDF-1.7 wrong") } },
          ...{ amountConfirmed: true, today: TODAY },
        },
        world.actor,
        world.deps,
      );
      await removeSignedCopy(id, world.actor, world.deps);
      expect((await world.form()).documents).toMatchObject([
        { id, status: "DOWNLOADED", hasSignedFile: false },
      ]);
    }));

  it("loses its draft on anonymization, and the finished one stays", () =>
    withLeaver(async (world) => {
      const { id } = await world.create(agreementInput);
      await world.finish(id);
      await world.create(noticeInput);
      await anonymizeContracts(world.tx, world.memberId);
      const left = await world.tx.contractDocument.findMany({
        where: { memberId: world.memberId },
      });
      expect(left.map((document) => document.id)).toEqual([id]);

      await world.tx.member.update({
        where: { id: world.memberId },
        data: { anonymizedAt: new Date(), displayName: "Volt munkatárs #1" },
      });
      // To be read, and nothing else.
      expect(await world.form()).toMatchObject({ details: null, draft: null, documents: [{ id }] });
      expect((await getContractForEditing(id, world.deps)).id).toBe(id);
      await expect(world.create(noticeInput)).rejects.toThrow("not_found");
      await expect(
        createNextVersion({ documentId: id, today: TODAY }, world.actor, world.deps),
      ).rejects.toThrow("not_found");
    }));
});
