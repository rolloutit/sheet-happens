// @vitest-environment node
/** Salaries and amendments on a real Postgres. Runs with `pnpm test:db` and leaves nothing behind. */
import { afterAll, describe, expect, it } from "vitest";

import { inlinesToText, listGaps, listInlines } from "@/src/lib/contracts";
import { changePay, getPayChangeContext } from "@/src/server/client-billing";
import { prisma } from "@/src/server/db/client";
import { getSalaryHistory, removeBaseSalary, type SalaryChange } from "@/src/server/salaries";
import type { ObjectStorage } from "@/src/server/storage";
import { anonymizeContracts } from "@/src/server/users/anonymize-contracts";
import {
  scheduleMemberProfileTransition,
  syncScheduleWithProfile,
} from "@/src/server/users/profile-transition";

import {
  createAmendment,
  getDetailsForEmployee,
  listAmendmentStatusForAdmin,
  saveDetailsForEmployee,
} from "./amendments";
import type { ContractTx } from "./db";
import type { ContractDetailsInput } from "./details";
import {
  createNextVersion,
  finishContract,
  getContractForEditing,
  keepProjectTerms,
  saveContractDraft,
  withdrawContract,
} from "./documents";
import { createContractFile } from "./files";
import { removeSignedCopy, uploadSignedCopy } from "./signed-copies";
import { amendmentDetails, wordText } from "./test-support";

const TODAY = "2026-07-01";
const PDF = Buffer.from("%PDF-1.7 signed");

afterAll(() => prisma.$disconnect());

/** An employee since March 2024, of whose salary the app knows nothing yet. */
async function withEmployee(work: (world: World) => Promise<void>) {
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
      email: "hajnalka.komuves@example.com",
      firstName: "Hajnalka",
      lastName: "Kőműves",
      displayName: "Hajnalka Kőműves",
      currentProfile: "EMPLOYEE",
      timezone: "Europe/Budapest",
      locale: "hu-HU",
      status: "ACTIVE",
      employmentSchedules: {
        create: {
          validFrom: new Date("2024-03-01"),
          preset: "FULL_40",
          createdByMemberId: admin.id,
        },
      },
    },
  });
  const memberId = member.id;
  const storage = {
    putObject: async ({ key }: { key: string }) => ({ bucket: "test", key }),
    deleteObject: async () => undefined,
  } as unknown as ObjectStorage;
  const actor = { actorMemberId: admin.id };
  const deps = { tx, storage, now: new Date(TODAY) };
  const db = {
    $transaction: (run: (inner: ContractTx) => Promise<unknown>) => run(tx),
  } as unknown as typeof prisma;

  const world = {
    ...{ tx, actor, deps, memberId },
    fillDetails: () =>
      saveDetailsForEmployee(
        { memberId, fields: amendmentDetails as ContractDetailsInput },
        actor,
        deps,
      ),
    pay: (amount: string, validFrom: string, previous: SalaryChange["previous"] = null) =>
      changePay(
        {
          ...{ memberId, projectAssignmentId: null, internal: null, client: null },
          salary: { amount, validFrom, currencyCode: "HUF", previous },
          note: "Yearly review",
        },
        actor,
        { db },
      ),
    history: async () =>
      (await getSalaryHistory(memberId, { db: tx })).periods.map(
        ({ validFrom, validTo, amount }) => `${validFrom}..${validTo ?? ""} ${amount}`,
      ),
    rows: () => listAmendmentStatusForAdmin(TODAY, { ...deps, memberId }),
    create: (effectiveFrom = TODAY) =>
      createAmendment({ memberId, effectiveFrom, today: TODAY }, actor, deps),
    finish: async (documentId: string) => {
      const { revision } = await getContractForEditing(documentId, deps);
      await finishContract({ documentId, revision }, actor, deps);
    },
  };
  return world;
}

const FIRST = { validFrom: "2024-03-01", amount: "310000" };
const runs = describe.runIf(process.env.RUN_DB_TESTS === "1");

runs("base salaries", () => {
  it("take the salary they replace once, and only when it is not known", () =>
    withEmployee(async ({ pay, history, memberId, tx }) => {
      const context = await getPayChangeContext({ memberId, today: TODAY }, { db: tx as never });
      expect(context.salary).toEqual({ periods: [], employedSince: "2024-03-01" });

      await expect(pay("345000", TODAY, { ...FIRST, validFrom: TODAY })).rejects.toThrow(
        "previous_invalid",
      );
      await expect(pay("310000", TODAY, FIRST)).rejects.toThrow("previous_invalid");
      await pay("345000", TODAY, FIRST);
      expect(await history()).toEqual(["2024-03-01..2026-07-01 310000", "2026-07-01.. 345000"]);

      await expect(pay("400000", "2026-10-01", FIRST)).rejects.toThrow("previous_known");
      await expect(pay("345000", "2026-10-01")).rejects.toThrow("unchanged");
      await pay("400000", "2026-10-01");
      expect(await history()).toContain("2026-07-01..2026-10-01 345000");
    }));

  it("can get the earlier salary later", () =>
    withEmployee(async ({ pay, history }) => {
      await pay("345000", TODAY);
      await pay("345000", TODAY, FIRST);
      expect(await history()).toEqual(["2024-03-01..2026-07-01 310000", "2026-07-01.. 345000"]);
    }));

  it("run on when a change is taken back", () =>
    withEmployee(async ({ pay, history, tx, actor, memberId }) => {
      await pay("345000", TODAY, FIRST);
      const { periods } = await getSalaryHistory(memberId, { db: tx });
      await removeBaseSalary(periods[1]!.id, actor, { tx });
      expect(await history()).toEqual(["2024-03-01.. 310000"]);
      await expect(removeBaseSalary(periods[1]!.id, actor, { tx })).rejects.toThrow("not_found");
    }));

  it("leave the internal hourly rate alone, and are only for employees", () =>
    withEmployee(async ({ pay, tx, memberId }) => {
      await pay("345000", TODAY, FIRST);
      expect(await tx.memberDefaultRatePeriod.count({ where: { memberId } })).toBe(0);
      await tx.member.update({
        where: { id: memberId },
        data: { currentProfile: "CONTRACTOR" },
      });
      await expect(pay("400000", "2026-10-01")).rejects.toThrow("not_an_employee");
    }));

  it("end when an employee becomes a contractor, and start anew if they are hired again", () =>
    withEmployee(async (world) => {
      const { tx, pay, history, memberId, actor, deps } = world;
      await tx.memberProfilePeriod.create({
        data: { memberId, profile: "EMPLOYEE", validFrom: new Date(FIRST.validFrom) },
      });
      const become = (profile: "CONTRACTOR" | "EMPLOYEE", day: string) =>
        scheduleMemberProfileTransition(
          { memberId, ...actor, profile, validFrom: new Date(day) },
          {
            db: { $transaction: (run: (inner: never) => unknown) => run(tx as never) } as never,
            now: () => new Date(day),
            syncSchedule: syncScheduleWithProfile,
          },
        );
      await pay("345000", TODAY, FIRST);
      await pay("400000", "2026-10-01");

      await become("CONTRACTOR", "2026-08-01");
      expect(await history()).toEqual([
        "2024-03-01..2026-07-01 310000",
        "2026-07-01..2026-08-01 345000",
      ]);

      await become("EMPLOYEE", "2026-11-01");
      const states = async () =>
        (await listAmendmentStatusForAdmin("2026-11-01", { ...deps, memberId })).map((row) => [
          row.effectiveFrom,
          row.state,
        ]);
      expect(await states()).toEqual([[null, "unknown"]]);
      await pay("500000", "2026-11-01");
      expect(await states()).toEqual([["2026-11-01", "original"]]);
    }));
});

runs("employment contract amendments", () => {
  it("go from an unknown salary to a signed amendment", () =>
    withEmployee(async (world) => {
      const states = async () =>
        (await world.rows()).map((row) => [row.effectiveFrom, row.salary?.amount, row.state]);
      expect(await states()).toEqual([[null, undefined, "unknown"]]);
      await world.pay("310000", FIRST.validFrom);
      expect(await states()).toEqual([["2024-03-01", "310000", "original"]]);
      // The first salary changes nothing.
      await expect(world.create(FIRST.validFrom)).rejects.toThrow("no_salary_change");

      await world.pay("345000", TODAY);
      expect(await states()).toEqual([[TODAY, "345000", "missing"]]);
      const { id } = await world.create();
      expect(await world.create()).toEqual({ id });

      const draft = await getContractForEditing(id, world.deps);
      expect(draft).toMatchObject({ kind: "amendment", languages: ["hu"], projectName: null });
      expect(draft.reference).toBe("KOMUVES-H-MUNKASZERZODES-20260701");
      expect(draft.form.suggestions).toMatchObject({
        "employee.legalName": "Kőműves Hajnalka",
        "employee.contractDate": "2024-03-01",
      });
      expect(listGaps(draft.content.hu!)).toContain("employee.socialSecurityNumber");
      await expect(world.finish(id)).rejects.toThrow("gaps_left");
      await world.fillDetails();
      await world.finish(id);
      expect(await states()).toEqual([[TODAY, "345000", "unsigned"]]);

      const file = await createContractFile(
        { documentId: id, language: "hu", format: "docx" },
        world.actor,
        world.deps,
      );
      expect(file.filename).toBe("KOMUVES-H-MUNKASZERZODES-20260701.docx");
      expect(wordText(file.bytes)).toContain("háromszáznegyvenötezer forint");
      await expect(
        createContractFile(
          { documentId: id, language: "en", format: "docx" },
          world.actor,
          world.deps,
        ),
      ).rejects.toThrow("not_found");
      await expect(keepProjectTerms(id, world.actor, world.deps)).rejects.toThrow("not_found");

      await uploadSignedCopy(
        { target: { documentId: id }, file: { bytes: PDF }, amountConfirmed: true, today: TODAY },
        world.actor,
        world.deps,
      );
      expect(await states()).toEqual([[TODAY, "345000", "signed"]]);
      const [stored] = await world.tx.document.findMany({
        where: { ownerMemberId: world.memberId },
      });
      expect(stored!.type).toBe("EMPLOYMENT_AMENDMENT");
    }));

  it("take one made elsewhere", () =>
    withEmployee(async (world) => {
      await world.pay("345000", TODAY, FIRST);
      const { id } = await uploadSignedCopy(
        {
          target: { memberId: world.memberId, effectiveFrom: TODAY },
          ...{ file: { bytes: PDF }, amountConfirmed: true, today: TODAY },
        },
        world.actor,
        world.deps,
      );
      expect((await world.rows())[0]).toMatchObject({
        state: "signed",
        document: { hasText: false, amount: "345000" },
      });
      await removeSignedCopy(id, world.actor, world.deps);
      expect((await world.rows())[0]!.state).toBe("missing");
    }));

  it("follow the salary while a draft, and go on in a new version afterwards", () =>
    withEmployee(async (world) => {
      await world.fillDetails();
      await world.pay("345000", TODAY, FIRST);
      const { id } = await world.create();
      await world.pay("350000", TODAY);
      const draft = await getContractForEditing(id, world.deps);
      const text = listInlines(draft.content.hu!)
        .map((inline) => inlinesToText([inline], draft.values, "hu"))
        .join("");
      expect(text).toContain("háromszázötvenezer forint");

      const edited = JSON.parse(
        JSON.stringify(draft.content.hu).replace("három egyező", "négy egyező"),
      );
      const { revision } = await saveContractDraft(
        {
          ...{ documentId: id, revision: draft.revision, issuedOn: TODAY, checkLanguage: null },
          content: { hu: edited },
        },
        world.deps,
      );
      await finishContract({ documentId: id, revision }, world.actor, world.deps);
      await world.pay("360000", TODAY);
      expect((await world.rows())[0]!.amountDiffers).toBe(true);

      const next = await createNextVersion(
        { documentId: id, today: TODAY },
        world.actor,
        world.deps,
      );
      const version = await getContractForEditing(next.id, world.deps);
      expect(version.values.fee?.amount).toBe("360000");
      expect(version.reference).toMatch(/-V2$/);
      expect(JSON.stringify(version.content.hu)).toContain("négy egyező");
      await world.finish(next.id);
      expect((await world.rows())[0]!.history.map(({ status }) => status)).toEqual([
        "DOWNLOADED",
        "VOID",
      ]);
      expect(await withdrawContract(next.id, world.actor, world.deps)).toEqual({ removed: false });
    }));

  it("say when the salary they replace is not the same any more", () =>
    withEmployee(async (world) => {
      await world.fillDetails();
      await world.pay("345000", TODAY, FIRST);
      const { id } = await world.create();
      await world.finish(id);
      const differences = async () => {
        const [row] = await world.rows();
        return [row!.effectiveFrom, row!.amountDiffers, row!.previousDiffers];
      };
      expect(await differences()).toEqual([TODAY, false, false]);

      // A raise from before it that was entered later.
      await world.pay("320000", "2026-05-01");
      expect(await differences()).toEqual([TODAY, false, true]);

      const next = await createNextVersion(
        { documentId: id, today: TODAY },
        world.actor,
        world.deps,
      );
      expect((await getContractForEditing(next.id, world.deps)).values.previousFee?.amount).toBe(
        "320000",
      );
      await world.finish(next.id);
      expect(await differences()).toEqual([TODAY, false, false]);
    }));

  it("have one version of each number, which the orders' own index does not see to", () =>
    withEmployee(async (world) => {
      await world.pay("345000", TODAY, FIRST);
      const { id } = await world.create();
      const { version, effectiveFrom, ...record } =
        await world.tx.contractDocument.findUniqueOrThrow({ where: { id } });
      await expect(
        world.tx.contractDocument.create({
          data: {
            ...{ version, effectiveFrom, type: record.type, memberId: world.memberId },
            ...{ reference: "TWICE", baseSalary: "1", currencyCode: "HUF" },
            ...{ issuedOn: effectiveFrom, createdByMemberId: world.actor.actorMemberId },
          },
        }),
      ).rejects.toThrow(/[Uu]nique/);
    }));

  it("cannot be asked about somebody else's kind of contract", () =>
    withEmployee(async ({ tx, memberId, deps }) => {
      await tx.member.update({ where: { id: memberId }, data: { currentProfile: "CONTRACTOR" } });
      await expect(getDetailsForEmployee(memberId, deps)).rejects.toThrow("not_an_employee");
    }));

  it("check the identifiers, and never log them", () =>
    withEmployee(async (world) => {
      const save = (fields: ContractDetailsInput) =>
        saveDetailsForEmployee({ memberId: world.memberId, fields }, world.actor, world.deps);
      await expect(save({ "employee.socialSecurityNumber": "123456789" })).rejects.toThrow(
        "invalid_identifier",
      );
      await expect(save({ "contractor.taxNumber": "1" })).rejects.toThrow("invalid_field");
      await save({ "employee.socialSecurityNumber": "123 456 788" });
      const { details } = await getDetailsForEmployee(world.memberId, world.deps);
      expect(details["employee.socialSecurityNumber"]).toBe("123456788");

      await world.fillDetails();
      const logged = JSON.stringify(
        await world.tx.auditLog.findMany({ where: { action: "employee_legal_profile.updated" } }),
      );
      expect(logged).toContain("motherName");
      for (const key of ["socialSecurityNumber", "taxIdentifier", "motherName"] as const) {
        expect(logged).not.toContain(amendmentDetails[`employee.${key}`]);
      }
    }));

  it("lose the drafts and the identifiers on anonymization, and keep the finished ones", () =>
    withEmployee(async (world) => {
      await world.fillDetails();
      await world.pay("345000", TODAY, FIRST);
      const finished = await world.create();
      await world.finish(finished.id);
      await world.pay("400000", "2026-10-01");
      await world.create("2026-10-01");

      await anonymizeContracts(world.tx, world.memberId);
      const { memberId } = world;
      expect(await world.tx.employeeLegalProfile.count({ where: { memberId } })).toBe(0);
      expect(await world.tx.baseSalaryPeriod.count({ where: { memberId, note: null } })).toBe(3);
      const left = await world.tx.contractDocument.findMany({ where: { memberId } });
      expect(left.map(({ id }) => id)).toEqual([finished.id]);

      await world.tx.member.update({
        where: { id: memberId },
        data: { deletedAt: new Date(), anonymizedAt: new Date() },
      });
      expect((await world.rows()).map((row) => [row.ended, row.state])).toEqual([
        [true, "unsigned"],
      ]);
      await expect(getDetailsForEmployee(memberId, world.deps)).rejects.toThrow("not_found");
    }));
});
