// @vitest-environment node
/**
 * The queue on a real Postgres, against a QUiCK that only exists here and keeps what it is sent. Runs
 * with `pnpm test:db`. The sender is a stand-in; the real one for invoices is in `invoices.db.test.ts`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/src/server/db/client";

import { getQuickMissingInvoices, QuickError } from ".";
import { processQuickSends, requestQuickSend, type QuickSenders } from "./sends";

const TODAY = "2023-07-20";
const env = { QUICK_API_TOKEN: "test" };
const MINUTE = 60_000;

type Item = { id: number; number: string; costTypes: number[]; isLocked: boolean };
type Fault = "lost_answer" | "refused" | "down";
/** What is in QUiCK, and what goes wrong with the next request of a kind. */
let quick: {
  costTypes: { id: number; name: string }[];
  items: Item[];
  faults: Partial<Record<"create" | "upload" | "book", Fault>>;
};

function write<T>(kind: keyof typeof quick.faults, work: () => T): T {
  const fault = quick.faults[kind];
  delete quick.faults[kind];
  if (fault === "refused") throw new QuickError("rejected");
  if (fault === "down") throw new QuickError("unclear");
  const answer = work();
  if (fault === "lost_answer") throw new QuickError("unclear");
  return answer;
}

const fetchQuick = async (input: string | URL | Request, init?: RequestInit) => {
  const { pathname, searchParams } = new URL(String(input));
  if (pathname === "/2/expense-types/") return Response.json({ expense_types: quick.costTypes });
  if (pathname === "/2/expense-types/create/") {
    const { expense_types } = JSON.parse(String(init!.body)) as {
      expense_types: [Item & { name: string }];
    };
    try {
      return write("create", () => {
        const id = 100 + quick.costTypes.length;
        quick.costTypes.push({ id, name: expense_types[0].name });
        return Response.json({ success_ids: [id], failure_count: 0 });
      });
    } catch (error) {
      return new Response("{}", { status: (error as QuickError).code === "rejected" ? 400 : 502 });
    }
  }
  if (pathname === "/2/expenses/") {
    const expenses = searchParams.has("is_incomplete")
      ? [{ id: 900, partner: 81, invoice_number: "nav 1", currency: 1, assignments: [] }]
      : [{ id: 901, partner: 81, invoice_number: "Q-1", currency: 1, assignments: [] }];
    const results = { currencies: [], expense_types: [], expenses };
    return Response.json({ next: null, results });
  }
  throw new Error(`unexpected ${pathname}`);
};
const deps = { env, fetch: fetchQuick as unknown as typeof fetch };

describe.runIf(process.env.RUN_DB_TESTS === "1")("the queue to QUiCK in Postgres", () => {
  let memberId = "";
  let costTypeIds: string[] = [];
  /** Counts the requests to upload, whatever became of them. */
  const upload = vi.fn();

  const senders: QuickSenders = {
    INVOICE: async ({ documentKey }) => ({
      costTypeIds,
      find: async (expenseId) => {
        const item = quick.items.find(({ id, number }) =>
          expenseId === null ? number === documentKey : id === expenseId,
        );
        return item ? { expenseId: item.id, isLocked: item.isLocked, difference: null } : null;
      },
      prepareUpload: async () => async () => {
        upload();
        return write("upload", () => {
          const id = 500 + quick.items.length;
          quick.items.push({ id, number: documentKey, costTypes: [], isLocked: false });
          return id;
        });
      },
      book: async (expenseId, quickIdOf) =>
        write("book", () => {
          quick.items.find(({ id }) => id === expenseId)!.costTypes = costTypeIds.map(quickIdOf);
        }),
    }),
  };
  let now = new Date("2023-07-20T10:00:00Z");
  const document = () => ({ kind: "INVOICE" as const, memberId, documentKey: "A-1" });
  const request = () => requestQuickSend(document(), prisma, now);
  const tick = (minutesLater = 0) => {
    now = new Date(now.getTime() + minutesLater * MINUTE);
    return processQuickSends({ now, senders, deps });
  };
  const row = () => prisma.quickSend.findFirstOrThrow({ where: { memberId } });

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await cleanUp();
    memberId = (
      await prisma.member.create({
        data: {
          ...{ firstName: "Soma", lastName: "Számlázó", displayName: "Soma Számlázó" },
          ...{ email: "soma@quick-send-test.example", role: "MEMBER", status: "ACTIVE" },
          ...{ currentProfile: "CONTRACTOR", timezone: "Europe/Budapest", locale: "hu-HU" },
        },
      })
    ).id;
  });
  beforeEach(async () => {
    upload.mockClear();
    await prisma.quickSend.deleteMany({ where: { memberId } });
    await deleteCostTypes();
    const known = { id: 1, name: "Atlas (send test)" };
    quick = { costTypes: [known], items: [], faults: {} };
    const types = [
      { name: known.name, quickId: known.id },
      { name: "Vega (send test)", pendingKey: "vega (send test)" },
    ];
    costTypeIds = [];
    for (const data of types) costTypeIds.push((await prisma.quickCostType.create({ data })).id);
  });
  afterAll(async () => {
    await cleanUp();
    vi.restoreAllMocks();
    await prisma.$disconnect();
  });

  it("leaves a kind that has no sender", async () => {
    await request();
    expect(await processQuickSends({ now, senders: {}, deps })).toMatchObject({ sent: 0 });
    expect(await row()).toMatchObject({ status: "PENDING", attemptCount: 0 });
  });

  it("waits without a token", async () => {
    await request();
    await processQuickSends({ now, senders, deps: { ...deps, env: {} } });
    expect(await row()).toMatchObject({
      status: "PENDING",
      attemptCount: 0,
      uploadStartedAt: null,
    });
  });

  it("uploads, creates the new cost type, and books the split", async () => {
    await request();
    expect(await tick()).toMatchObject({ sent: 1 });
    expect(quick.costTypes).toEqual([
      { id: 1, name: "Atlas (send test)" },
      { id: 101, name: "Vega (send test)" },
    ]);
    expect(quick.items).toEqual([{ id: 500, number: "A-1", costTypes: [1, 101], isLocked: false }]);
    expect(await row()).toMatchObject({ status: "SENT", expenseId: 500, lastError: null });
    expect(await prisma.quickCostType.findUnique({ where: { id: costTypeIds[1] } })).toMatchObject({
      ...{ quickId: 101, pendingKey: null },
    });
    const logged = await prisma.auditLog.findFirstOrThrow({ where: { action: "quick_send.sent" } });
    expect(logged.after).toEqual({ kind: "INVOICE", memberId, expenseId: 500 });
    // Done: nothing is due any more.
    expect(await tick(24 * 60)).toMatchObject({ sent: 0 });
  });

  it("books a document asked for twice over the same item", async () => {
    await Promise.all([request(), request()]);
    await tick();
    costTypeIds = costTypeIds.slice(0, 1);
    await request();
    expect(await tick()).toMatchObject({ sent: 1 });
    expect(quick.items).toMatchObject([{ id: 500, costTypes: [1] }]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("finds an item whose upload was never answered", async () => {
    await request();
    quick.faults = { upload: "lost_answer" };
    expect(await tick()).toMatchObject({ retrying: 1 });
    expect(await row()).toMatchObject({ status: "PENDING", lastError: "unclear", expenseId: null });
    expect(await tick()).toMatchObject({ sent: 0, retrying: 0 }); // not due yet
    expect(await tick(1)).toMatchObject({ sent: 1 });
    expect(quick.items).toHaveLength(1);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("never uploads again while it is not known whether it arrived", async () => {
    await request();
    quick.faults = { upload: "down" };
    let runs = 0;
    while ((await row()).status !== "FAILED") {
      await tick(24 * 60);
      runs += 1;
    }
    expect(runs).toBe(8);
    await request();
    await tick();
    expect(await row()).toMatchObject({ status: "PENDING", lastError: "unclear" });
    expect(upload).toHaveBeenCalledTimes(1);
    // Not a cost type either, for a cost that is not there.
    expect(quick.costTypes).toHaveLength(1);

    // Somebody uploads it by hand, and the split is booked on that one.
    quick.items = [{ id: 700, number: "A-1", costTypes: [], isLocked: false }];
    expect(await tick(24 * 60)).toMatchObject({ sent: 1 });
    expect(quick.items).toEqual([{ id: 700, number: "A-1", costTypes: [1, 101], isLocked: false }]);
  });

  it("uploads again what QUiCK refused", async () => {
    await request();
    quick.faults = { upload: "refused" };
    await tick();
    expect(await row()).toMatchObject({ lastError: "rejected", uploadStartedAt: null });
    expect(await tick(1)).toMatchObject({ sent: 1 });
    expect(quick.items).toHaveLength(1);
  });

  it("may upload later when the file could not even be read", async () => {
    await request();
    const broken: QuickSenders = {
      INVOICE: async (input, own) => ({
        ...(await senders.INVOICE!(input, own))!,
        prepareUpload: async () => {
          throw new TypeError("storage is down");
        },
      }),
    };
    await processQuickSends({ now, senders: broken, deps });
    expect(await row()).toMatchObject({ lastError: "unexpected", uploadStartedAt: null });
    expect(await tick(1)).toMatchObject({ sent: 1 });
  });

  it("goes on with the split when only that failed", async () => {
    await request();
    quick.faults = { book: "lost_answer" };
    await tick();
    expect(await row()).toMatchObject({ status: "PENDING", expenseId: 500 });
    expect(await tick(1)).toMatchObject({ sent: 1 });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(quick.costTypes).toHaveLength(2);
  });

  it("creates a cost type once, also when the answer is lost", async () => {
    await request();
    quick.faults = { create: "lost_answer" };
    expect(await tick()).toMatchObject({ retrying: 1 });
    expect(await tick(1)).toMatchObject({ sent: 1 });
    expect(quick.costTypes).toHaveLength(2);
    expect(quick.items[0]!.costTypes).toEqual([1, 101]);
  });

  it("takes the cost type somebody made in QUiCK under the same name", async () => {
    quick.costTypes.push({ id: 55, name: "VEGA  (send test)" });
    await request();
    expect(await tick()).toMatchObject({ sent: 1 });
    expect(quick.costTypes).toHaveLength(2);
    expect(quick.items[0]!.costTypes).toEqual([1, 55]);
  });

  it("does not book on a cost type that is gone from QUiCK", async () => {
    await prisma.quickCostType.update({
      where: { id: costTypeIds[0] },
      data: { missingSince: now },
    });
    costTypeIds = costTypeIds.slice(0, 1);
    await request();
    await tick();
    expect(await row()).toMatchObject({ status: "PENDING", lastError: "cost_type_gone" });
  });

  it("leaves a checked item alone", async () => {
    quick.items = [{ id: 700, number: "A-1", costTypes: [1], isLocked: true }];
    await request();
    expect(await tick()).toMatchObject({ skipped: 1 });
    expect(await row()).toMatchObject({ status: "SKIPPED", expenseId: 700 });
    expect(quick.items[0]!.costTypes).toEqual([1]);
    expect(quick.costTypes).toHaveLength(1);
    expect(upload).not.toHaveBeenCalled();
  });

  it("stays due when it is asked for again while it is being sent", async () => {
    await request();
    const slow: QuickSenders = {
      INVOICE: async (input, own) => {
        const document = (await senders.INVOICE!(input, own))!;
        return {
          ...document,
          book: async (...args) => {
            await requestQuickSend(
              { kind: "INVOICE", ...input },
              prisma,
              new Date(now.getTime() + 1),
            );
            await document.book(...args);
          },
        };
      },
    };
    await processQuickSends({ now, senders: slow, deps });
    expect(await row()).toMatchObject({ status: "PENDING", expenseId: 500 });
    expect(await tick(1)).toMatchObject({ sent: 1 });
    expect(quick.items).toHaveLength(1);
  });

  it("lists the accepted invoices that are not in QUiCK, with where they stand", async () => {
    const accept = async (
      month: string,
      invoiceNumber: string,
      status: "ACCEPTED" | "UPLOADED",
    ) => {
      const [periodStart, periodEnd] = [new Date(`${month}-01`), new Date(`${month}-28`)];
      const sheet = await prisma.timesheet.create({
        data: {
          ...{ contractorMemberId: memberId, periodStart, periodEnd, currencyCode: "HUF" },
          status: "INVOICED",
        },
      });
      const revision = await prisma.timesheetRevision.create({
        data: {
          ...{ timesheetId: sheet.id, revisionNumber: 1, status: "INVOICED", totalMinutes: 60 },
          ...{ submittedAt: now, currencyCode: "HUF", totalAmount: "10000" },
          createdByMemberId: memberId,
        },
      });
      const file = await prisma.document.create({
        data: {
          ...{ type: "CONTRACTOR_INVOICE", ownerMemberId: memberId, uploadedByMemberId: memberId },
          ...{ storageKey: `quick-send-test/${month}`, originalFilename: "invoice.pdf" },
          ...{ storageBucket: "test", contentType: "application/pdf", byteSize: 1 },
        },
      });
      await prisma.contractorInvoice.create({
        data: {
          ...{ timesheetId: sheet.id, timesheetRevisionId: revision.id, documentId: file.id },
          ...{ role: "ORIGINAL", status, invoiceNumber, declaredAmount: "10000" },
          ...{ currencyCode: "HUF", uploadedByMemberId: memberId, reviewedAt: now },
        },
      });
    };
    await accept("2022-12", "OLD-1", "ACCEPTED");
    await accept("2023-02", "q – 1", "ACCEPTED");
    await accept("2023-03", "NAV1", "ACCEPTED");
    await accept("2023-04", "a -1", "ACCEPTED");
    await accept("2023-05", "B-2", "UPLOADED");
    await request();

    const own = async () => {
      const { invoices } = await getQuickMissingInvoices(TODAY, deps);
      return invoices!.filter((invoice) => invoice.memberId === memberId);
    };
    // Without a partner there is nothing to look for them by.
    expect((await own()).map(({ month, reason }) => [month, reason])).toEqual([
      ["2023-04", "no_partner"],
      ["2023-03", "no_partner"],
      ["2023-02", "no_partner"],
    ]);

    await prisma.quickMemberPairing.create({
      data: { memberId, partnerId: 81, partnerName: "Soma Számlázó e.v." },
    });
    // The one from NAV is there, although QUiCK calls it incomplete.
    expect(await own()).toMatchObject([
      {
        ...{ invoiceNumber: "a -1", month: "2023-04", reason: "not_found", amount: "10000.00" },
        ...{ send: { status: "PENDING", lastError: null }, canSend: false },
      },
    ]);

    // One that is there comes back when dividing it was asked for and went wrong.
    const split = { kind: "INVOICE" as const, memberId, documentKey: "Q-1" };
    const where = { kind_memberId_documentKey: split };
    await requestQuickSend(split, prisma, now);
    const states = [
      [{ status: "SKIPPED", lastError: "locked_differs" }, true],
      [{ status: "FAILED", lastError: "amount_differs" }, true],
      [{ status: "SKIPPED", lastError: null }, false],
      [{ status: "SENT", lastError: null }, false],
    ] as const;
    for (const [data, isListed] of states) {
      await prisma.quickSend.update({ where, data });
      const found = (await own()).find(({ month }) => month === "2023-02");
      expect(found?.send).toEqual(isListed ? data : undefined);
      if (found) expect(found).toMatchObject({ reason: "not_split", canSend: true });
    }
    expect(await getQuickMissingInvoices(TODAY, { env: {} })).toMatchObject({
      ...{ from: "2023-01", to: "2023-07", invoices: null, quickError: "not_configured" },
    });
  });
});

const deleteCostTypes = () =>
  prisma.quickCostType.deleteMany({
    where: { name: { endsWith: "(send test)", mode: "insensitive" } },
  });

async function cleanUp() {
  const members = { email: { endsWith: "@quick-send-test.example" } };
  await prisma.quickSend.deleteMany({ where: { member: members } });
  await prisma.contractorInvoice.deleteMany({ where: { timesheet: { contractor: members } } });
  await prisma.document.deleteMany({ where: { owner: members } });
  await prisma.timesheet.deleteMany({ where: { contractor: members } });
  await prisma.auditLog.deleteMany({ where: { action: { startsWith: "quick_" } } });
  await prisma.member.deleteMany({ where: members });
  await prisma.quickSettings.deleteMany();
  await deleteCostTypes();
}
