// @vitest-environment node
/** Salaries from payslips, on a real Postgres. Runs with `pnpm test:db` and leaves nothing behind. */
import { afterAll, describe, expect, it } from "vitest";

import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { buildSyntheticPayslipPdf } from "@/src/server/payslips/synthetic-payslip-pdf";
import type { ObjectStorage } from "@/src/server/storage";

import { listSalaryProposals, saveFirstSalaries } from "./payslip-salaries";
import { getSalaryHistory } from "./salaries";

afterAll(() => prisma.$disconnect());

type World = Awaited<ReturnType<typeof createWorld>>;

async function inWorld(work: (world: World) => Promise<void>) {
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

/** What stands on the payslip of a month. `null`: a file that is no payslip. */
type Payslips = Record<string, { base: string; regular?: string } | null>;

const HEADERS = ["2026. június", "2026. július", "2026. augusztus", "2026. szeptember"];

async function createWorld(tx: Prisma.TransactionClient) {
  const admin = await tx.member.findFirstOrThrow({ where: { role: "ADMIN" } });
  const files = new Map<string, Uint8Array>();
  const memberIds: string[] = [];
  const storage = {
    getObject: async ({ key }: { key: string }) => {
      const body = files.get(key);
      if (!body) throw new Error("No such file");
      return { body };
    },
  } as unknown as ObjectStorage;

  async function employee(
    firstName: string,
    payslips: Payslips,
    { employedSince = "2024-03-01", profile = "EMPLOYEE" as "EMPLOYEE" | "CONTRACTOR" } = {},
  ) {
    const { id } = await tx.member.create({
      data: {
        ...{ firstName, lastName: "Teszt", displayName: `Teszt ${firstName}` },
        email: `${firstName.toLowerCase()}@payslip-salaries-test.example`,
        ...{ currentProfile: profile, status: "ACTIVE" },
        ...{ timezone: "Europe/Budapest", locale: "hu-HU" },
        employmentSchedules: {
          create: {
            ...{ validFrom: new Date(employedSince), preset: "FULL_40" },
            createdByMemberId: admin.id,
          },
        },
      },
    });
    memberIds.push(id);
    for (const [month, page] of Object.entries(payslips)) {
      const storageKey = `${id}/${month}`;
      files.set(
        storageKey,
        page
          ? buildSyntheticPayslipPdf({
              ...page,
              name: `Teszt ${firstName}`,
              header: HEADERS[Number(month.slice(5)) - 6],
            })
          : new TextEncoder().encode("%PDF-broken"),
      );
      const document = await tx.document.create({
        data: {
          ...{ type: "PAYSLIP", status: "AVAILABLE", ownerMemberId: id },
          ...{ storageBucket: "test", storageKey, originalFilename: "payslip.pdf" },
          ...{ contentType: "application/pdf", byteSize: 1n, checksumSha256: "x" },
          uploadedByMemberId: admin.id,
        },
      });
      await tx.payslip.create({
        data: {
          ...{ employeeMemberId: id, documentId: document.id, status: "AVAILABLE" },
          ...{ periodStart: new Date(`${month}-01`), periodEnd: new Date(`${month}-28`) },
          publishedAt: new Date(),
        },
      });
    }
    return id;
  }

  return {
    ...{ tx, employee, actor: { actorMemberId: admin.id } },
    propose: () => listSalaryProposals({ tx, storage, memberIds }),
    history: async (memberId: string) =>
      (await getSalaryHistory(memberId, { db: tx })).periods.map(
        ({ validFrom, validTo, amount }) => [validFrom, validTo, Number(amount)],
      ),
  };
}

describe.runIf(process.env.RUN_DB_TESTS === "1")("base salaries from payslips", () => {
  it("takes the latest payslip, and starts where the salary became this much", async () => {
    await inWorld(async ({ employee, propose }) => {
      await employee("Anna", {
        ...{ "2026-06": { base: "500 000" }, "2026-07": { base: "550 000" } },
        ...{ "2026-08": { base: "550 000" }, "2026-09": { base: "550 000", regular: "410 000" } },
      });
      await employee("Balu", { "2026-08": { base: "600 000" }, "2026-09": { base: "600 000" } });
      await employee(
        "Cili",
        { "2026-08": { base: "700 000" }, "2026-09": { base: "700 000" } },
        { employedSince: "2026-08-17" },
      );
      expect(await propose()).toEqual([
        expect.objectContaining({
          ...{ memberName: "Teszt Anna", status: "found" },
          salary: {
            ...{ amount: "550000.00", currencyCode: "HUF", month: "2026-09" },
            ...{ validFrom: "2026-07-01", basis: "change", isUnpaid: false },
          },
        }),
        expect.objectContaining({
          salary: expect.objectContaining({ validFrom: "2026-08-01", basis: "first_payslip" }),
        }),
        expect.objectContaining({
          salary: expect.objectContaining({ validFrom: "2026-08-17", basis: "employment" }),
        }),
      ]);
    });
  });

  it("does not call it a change when a payslip in between is missing or cannot be read", async () => {
    await inWorld(async ({ employee, propose }) => {
      const [before, after] = [{ base: "500 000" }, { base: "550 000" }];
      await employee("Anna", { "2026-06": before, "2026-08": after, "2026-09": after });
      await employee("Balu", { "2026-06": before, "2026-07": null, "2026-08": after });
      await employee("Cili", { "2026-07": after, "2026-08": null, "2026-09": after });
      expect((await propose()).map((row) => row.status === "found" && row.salary)).toEqual(
        ["2026-08-01", "2026-08-01", "2026-07-01"].map((validFrom) =>
          expect.objectContaining({ validFrom, basis: "first_payslip" }),
        ),
      );
    });
  });

  it("offers nothing where the latest payslip says nothing, and marks who was not paid", async () => {
    await inWorld(async ({ employee, propose }) => {
      await employee("Anna", { "2026-08": { base: "500 000" }, "2026-09": null });
      await employee("Balu", {});
      await employee("Cili", { "2026-09": { base: "500 000", regular: "0" } });
      await employee(
        "Dani",
        { "2026-09": { base: "500 000" } },
        { ...{ profile: "CONTRACTOR" as const } },
      );
      expect(await propose()).toEqual([
        expect.objectContaining({ status: "unreadable", month: "2026-09" }),
        expect.objectContaining({ status: "no_payslip", month: null }),
        expect.objectContaining({ salary: expect.objectContaining({ isUnpaid: true }) }),
      ]);
    });
  });

  it("saves what was confirmed, and never over a salary that is there", async () => {
    await inWorld(async ({ tx, actor, employee, propose, history }) => {
      const anna = await employee("Anna", { "2026-09": { base: "500 000" } });
      const balu = await employee("Balu", { "2026-09": { base: "600 000" } });
      const save = (...salaries: Parameters<typeof saveFirstSalaries>[0]) =>
        saveFirstSalaries(salaries, actor, { tx });

      // The amount and the day the admin typed, not the ones on the payslip.
      await save({ memberId: anna, amount: "510000", validFrom: "2026-05-01" });
      expect(await history(anna)).toEqual([["2026-05-01", null, 510_000]]);
      expect((await propose()).map(({ memberId }) => memberId)).toEqual([balu]);
      expect(
        await tx.auditLog.count({
          where: { action: "base_salary.created", actorMemberId: actor.actorMemberId },
        }),
      ).toBeGreaterThan(0);

      await expect(
        save({ memberId: anna, amount: "520000", validFrom: "2026-09-01" }),
      ).rejects.toMatchObject({ code: "already_known" });
      expect(await history(anna)).toEqual([["2026-05-01", null, 510_000]]);
      await expect(save()).rejects.toMatchObject({ code: "nothing_chosen" });
    });
  });

  it("saves everybody or nobody", async () => {
    const { id: first } = await prisma.member.findFirstOrThrow({
      where: { currentProfile: "EMPLOYEE", deletedAt: null, baseSalaryPeriods: { none: {} } },
    });
    // Comes after the first one, so that one is written already when this one is refused.
    const nobody = "ffffffff-ffff-4fff-bfff-ffffffffffff";
    const admin = await prisma.member.findFirstOrThrow({ where: { role: "ADMIN" } });
    await expect(
      saveFirstSalaries(
        [first, nobody].map((memberId) => ({
          ...{ memberId, amount: "500000", validFrom: "2026-09-01" },
        })),
        { actorMemberId: admin.id },
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect((await getSalaryHistory(first)).periods).toEqual([]);
  });
});
