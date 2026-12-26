// @vitest-environment node
/**
 * Accepted contractor invoices on their way to QUiCK, on a real Postgres and against a QUiCK that only
 * exists here: it keeps items, answers over HTTP like the real one, and logs what was written. Runs
 * with `pnpm test:db`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getCompanyInvoiceDetails } from "@/src/server/contracts/invoice-parties";
import { prisma } from "@/src/server/db/client";
import { invoiceNumberKey } from "@/src/server/invoices/invoice-number";
import type { ObjectStorage } from "@/src/server/storage";
import { acceptInvoiceForAdmin } from "@/src/server/timesheets/admin-review";

import {
  correctInvoiceNumber,
  decideQuickSuspect,
  getQuickMissingInvoices,
  requestInvoiceSend,
  suggestInvoiceNumbers,
} from ".";
import { processQuickSends, QUICK_AUTO_SEND_ENV } from "./sends";

const MINUTE = 60_000;
const HUF = { id: 1, name: "HUF" };
const EUR = { id: 2, name: "EUR" };
const PARTNER = 81;
let ourCompany = "";
const VAT = { id: 27, name: "27%" };

type Line = {
  id: number;
  expense_type: number | null;
  net_amount: string | null;
  vat_amount: string | null;
  gross_amount: string | null;
  vat: { id: number; name: string; percent?: number } | null;
  tags: number[];
};
type Item = {
  id: number;
  partner: number | null;
  invoice_number: string | null;
  excluded: boolean;
  incomplete: boolean;
  checked: boolean;
  /** What stands in its file. Null for one without a file. */
  file: string | null;
  lines: Line[];
  currency?: typeof HUF;
  /** The days and the exchange rate, by their names in an answer. */
  details?: Record<string, string>;
};
let quick: {
  types: { id: number; name: string }[];
  items: Item[];
  writes: string[];
  nextId: number;
  /** Of the central bank. Null while it does not answer. */
  rates?: [day: string, rate: string][] | null;
};

const line = (net: number, type: number | null, rest: Partial<Line> = {}): Line => ({
  ...{ id: quick.nextId++, expense_type: type, net_amount: net.toFixed(2), vat: VAT, tags: [3] },
  ...{ vat_amount: (net * 0.27).toFixed(2), gross_amount: (net * 1.27).toFixed(2), ...rest },
});
const add = (invoice_number: string | null, lines: Line[], rest: Partial<Item> = {}) => {
  const item: Item = {
    ...{ id: quick.nextId++, partner: PARTNER, invoice_number, lines },
    ...{ excluded: false, incomplete: false, checked: false, file: null, ...rest },
  };
  quick.items.push(item);
  return item;
};
const detail = (item: Item) => ({
  id: item.id,
  partner: item.partner && { id: item.partner, name: "x" },
  artifact_filename: item.file && "there.pdf",
  ...{ invoice_number: item.invoice_number, currency: item.currency ?? HUF },
  ...item.details,
  excluded_from_accounting: item.excluded,
  assignments: item.lines.map((own) => ({
    ...own,
    expense_type: own.expense_type && { id: own.expense_type, name: "x" },
    tags: own.tags.map((id) => ({ id })),
  })),
  editable_fields: {
    invoice: ["tags", "assignments"],
    assignment: item.checked
      ? ["id", "expense_type", "tags"]
      : ["id", "expense_type", "net_amount"],
  },
});

const answer = async (input: string | URL | Request, init?: RequestInit) => {
  const { pathname, searchParams } = new URL(String(input));
  const body = () => JSON.parse(String(init!.body));
  if (pathname === "/arfolyamok.asmx") {
    // The central bank gets the days and the currency, and no token.
    expect(JSON.stringify(init)).not.toContain("Token");
    if (!quick.rates) return new Response(null, { status: 503 });
    return new Response(
      quick.rates
        .map(
          ([day, rate]) =>
            `&lt;Day date="${day}"&gt;&lt;Rate unit="1" curr="EUR"&gt;${rate}&lt;/Rate&gt;&lt;/Day&gt;`,
        )
        .join(""),
    );
  }
  if (pathname.startsWith("/file/")) {
    // The link is signed, and the token is not for the storage.
    expect(init?.headers).toBeUndefined();
    return new Response(
      quick.items
        .find(({ id }) => pathname === `/file/${id}`)!
        .file!.replace("@OUR-COMPANY", ourCompany),
    );
  }
  if (pathname === "/1/artifacts/expense/") {
    const files = quick.items.filter(({ id, file }) => file && body().ids.includes(id));
    return Response.json(
      files.map(({ id }) => ({ expense_id: id, url: `https://files.example/file/${id}?signed=1` })),
    );
  }
  if (init?.method !== "GET") quick.writes.push(`${init?.method} ${pathname}`);

  if (pathname === "/2/expense-types/") return Response.json({ expense_types: quick.types });
  if (pathname === "/2/expense-types/create/") {
    const id = quick.nextId++;
    quick.types.push({ id, name: body().expense_types[0].name });
    return Response.json({ success_ids: [id], failure_count: 0 });
  }
  if (pathname === "/2/expenses/create/") {
    const [{ filename, content }] = body().expenses;
    expect([filename, Buffer.from(content, "base64").toString()]).toEqual(["e.pdf", "%PDF-test"]);
    // Nothing is read from it yet.
    const { id } = add(null, [], {
      ...{ partner: null, incomplete: true, file: "%PDF-test" },
    });
    return Response.json({ processed: [id] }, { status: 201 });
  }
  if (pathname === "/2/expenses/") {
    const flag = (name: string) => searchParams.get(name) === "true";
    const search = (searchParams.get("search") ?? "").toLowerCase();
    const expenses = quick.items
      .filter(
        (item) =>
          item.incomplete === flag("is_incomplete") &&
          item.excluded === flag("is_excluded_from_accounting") &&
          (item.invoice_number ?? "").toLowerCase().includes(search),
      )
      .map(({ id, partner, invoice_number, lines }) => ({
        ...{ id, partner, invoice_number, currency: HUF.id },
        // The list names the rate by its id only.
        assignments: lines.map((own) => ({ ...own, vat: own.vat?.id ?? null })),
      }));
    const results = { currencies: [HUF], expense_types: [], expenses };
    return Response.json({ next: null, results });
  }

  const [, id, isUpdate] = /^\/2\/expenses\/(\d+)\/(update\/)?$/.exec(pathname) ?? [];
  const item = quick.items.find((own) => own.id === Number(id));
  if (!item) return new Response("{}", { status: 404 });
  if (isUpdate) {
    // Like there: what is not in the list is removed, and what has no id is new.
    const change = body();
    if (item.checked) return new Response("{}", { status: 400 });
    if (change.partner) item.partner = change.partner;
    if (change.invoice_number) item.invoice_number = change.invoice_number;
    // The day of issue has another name in a change.
    const { created_at: issued_at, fulfilled_at, due_at, exchange_rate, exchange_date } = change;
    const details = { issued_at, fulfilled_at, due_at, exchange_rate, exchange_date };
    item.details = { ...item.details, ...JSON.parse(JSON.stringify(details)) };
    if (change.assignments) {
      item.lines = change.assignments.map((own: Partial<Line> & { vat?: number }) => {
        const before = item.lines.find((old) => old.id === own.id);
        const { vat, ...rest } = own;
        return {
          ...{ id: quick.nextId++, tags: [], ...before, ...rest },
          vat: vat ? { ...VAT, id: vat } : null,
        };
      });
    }
  }
  return Response.json(detail(item));
};

const env = { QUICK_API_TOKEN: "test" };
const getObject = vi.fn(async () => ({ body: Buffer.from("%PDF-test") }));
const deps = {
  env,
  fetch: answer as unknown as typeof fetch,
  storage: () => ({ getObject }) as unknown as ObjectStorage,
  // `?` stands for a part that could not be read.
  readFile: async (bytes: Uint8Array) => {
    const text = Buffer.from(bytes).toString();
    return { text, isWhole: !text.includes("?") };
  },
};
/** What is on an invoice of the contractor to our company. */
const paper = (number: string, amount = "40 000") =>
  `Szilvi Számlás e.v. 11111111-1-11, Vevő: @OUR-COMPANY, ${number}, összesen: ${amount} Ft`;

describe.runIf(process.env.RUN_DB_TESTS === "1")("contractor invoices to QUiCK in Postgres", () => {
  const ids = { admin: "", member: "", atlas: "", vega: "", internal: "" };
  /** The profile of our company is only there for these tests. */
  let hasOwnCompany = false;
  let now = new Date("2023-07-20T10:00:00Z");
  const tick = (minutesLater = 0) => {
    now = new Date(now.getTime() + minutesLater * MINUTE);
    return processQuickSends({ now, deps });
  };
  const row = () => prisma.quickSend.findFirstOrThrow({ where: { memberId: ids.member } });
  /** What is booked, by the name of the cost type. */
  const booked = (item: Item) =>
    Object.fromEntries(
      item.lines.map(({ expense_type, net_amount, vat_amount }) => [
        quick.types.find(({ id }) => id === expense_type)?.name ?? null,
        [Number(net_amount), Number(vat_amount)],
      ]),
    );

  /** An uploaded invoice over a submitted month: hours by project, at 10 000 an hour. */
  async function invoice(
    month: string,
    invoiceNumber: string,
    hours: Partial<Record<"atlas" | "vega" | "internal", number>>,
    currencyCode = "HUF",
  ) {
    const day = new Date(`${month}-05`);
    const memberId = ids.member;
    const total = Object.values(hours).reduce((sum, own) => sum + own, 0);
    const sheet = await prisma.timesheet.create({
      data: {
        ...{ contractorMemberId: memberId, periodStart: new Date(`${month}-01`) },
        ...{ periodEnd: new Date(`${month}-28`), currencyCode, status: "INVOICED" },
      },
    });
    const revision = await prisma.timesheetRevision.create({
      data: {
        ...{ timesheetId: sheet.id, revisionNumber: 1, status: "INVOICED" },
        ...{ submittedAt: now, currencyCode, createdByMemberId: memberId },
        ...{ totalMinutes: Math.round(total * 60), totalAmount: String(total * 10_000) },
      },
    });
    await prisma.timesheet.update({
      where: { id: sheet.id },
      data: { currentRevisionId: revision.id },
    });
    for (const [name, own] of Object.entries(hours)) {
      const projectId = ids[name as keyof typeof hours];
      const key = { memberId, projectId };
      const assignment =
        (await prisma.projectAssignment.findFirst({ where: key })) ??
        (await prisma.projectAssignment.create({
          data: { ...key, validFrom: new Date("2023-01-01"), createdByMemberId: ids.admin },
        }));
      const entry = await prisma.timeEntry.create({
        data: {
          ...{ ...key, projectAssignmentId: assignment.id, localDate: day },
          ...{ durationMinutes: Math.round(own * 60), description: "Db test", source: "FORM" },
          ...{
            timezone: "Europe/Budapest",
            createdByMemberId: memberId,
            updatedByMemberId: memberId,
          },
        },
      });
      await prisma.timesheetSnapshotLine.create({
        data: {
          ...{ timesheetRevisionId: revision.id, sourceTimeEntryId: entry.id, ...key },
          ...{
            projectAssignmentId: assignment.id,
            localDate: day,
            durationMinutes: Math.round(own * 60),
          },
          ...{ description: "Db test", currencyCode },
          ...{
            hourlyRate: "10000",
            rateSource: "PROJECT_OVERRIDE",
            lineAmount: String(own * 10_000),
          },
        },
      });
    }
    const file = await prisma.document.create({
      data: {
        ...{ type: "CONTRACTOR_INVOICE", ownerMemberId: memberId, uploadedByMemberId: memberId },
        ...{ storageKey: `quick-invoice-test/${month}`, originalFilename: "e.pdf" },
        ...{ storageBucket: "test", contentType: "application/pdf", byteSize: 1 },
      },
    });
    const { id } = await prisma.contractorInvoice.create({
      data: {
        ...{ timesheetId: sheet.id, timesheetRevisionId: revision.id, documentId: file.id },
        ...{ role: "ORIGINAL", status: "UPLOADED", invoiceNumber, currencyCode },
        ...{ declaredAmount: String(total * 10_000), uploadedByMemberId: memberId },
      },
    });
    return { timesheetId: sheet.id, invoiceId: id };
  }
  const accept = (input: { timesheetId: string; invoiceId: string }) =>
    acceptInvoiceForAdmin({ ...input, actorMemberId: ids.admin }, { now });
  const accepted = async (...args: Parameters<typeof invoice>) => {
    const input = await invoice(...args);
    await accept(input);
    return input;
  };
  const autoSend = (value: "true" | "false") => {
    vi.stubEnv("QUICK_API_TOKEN", "test");
    vi.stubEnv(QUICK_AUTO_SEND_ENV, value);
  };

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await cleanUp();
    ids.admin = (await prisma.member.findFirstOrThrow({ where: { role: "ADMIN" } })).id;
    ids.member = (
      await prisma.member.create({
        data: {
          ...{ firstName: "Szilvi", lastName: "Számlás", displayName: "Szilvi Számlás" },
          ...{ email: "szilvi@quick-invoice-test.example", role: "MEMBER", status: "ACTIVE" },
          ...{ currentProfile: "CONTRACTOR", timezone: "Europe/Budapest", locale: "hu-HU" },
        },
      })
    ).id;
    const project = async (name: string, isInternal = false) =>
      (
        await prisma.project.create({
          data: {
            ...{ name, isInternal, slug: `quick-invoice-test-${name.slice(0, 4).toLowerCase()}` },
            ...{ createdByMemberId: ids.admin, updatedByMemberId: ids.admin },
          },
        })
      ).id;
    const company = await getCompanyInvoiceDetails();
    hasOwnCompany = !company.name;
    ourCompany = company.name ?? "Quick Invoice Test Kft.";
    if (hasOwnCompany) {
      await prisma.companyProfile.create({ data: { id: "system", legalName: ourCompany } });
    }
    await prisma.contractorProfile.create({
      data: {
        ...{ memberId: ids.member, businessName: "Szilvi Számlás e.v.", seat: "1111 Budapest" },
        ...{ taxNumber: "11111111-1-11", updatedByMemberId: ids.admin },
      },
    });
    ids.atlas = await project("Qatlas");
    ids.vega = await project("Qvega");
    ids.internal = await project("Qinternal", true);
  });
  beforeEach(async () => {
    autoSend("true");
    getObject.mockClear();
    await cleanDocuments();
    quick = {
      types: [{ id: 1, name: "Qatlas" }],
      items: [],
      writes: [],
      nextId: quick?.nextId ?? 500,
    };
    const { id: costTypeId } = await prisma.quickCostType.create({
      data: { name: "Qatlas", quickId: 1 },
    });
    await prisma.quickProjectPairing.create({ data: { projectId: ids.atlas, costTypeId } });
    await prisma.quickMemberPairing.create({
      data: { memberId: ids.member, partnerId: PARTNER, partnerName: "Szilvi Számlás e.v." },
    });
  });
  afterAll(async () => {
    await cleanUp();
    if (hasOwnCompany) await prisma.companyProfile.delete({ where: { id: "system" } });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await prisma.$disconnect();
  });

  it("queues with the acceptance, and only when that is switched on", async () => {
    const [first, second] = [
      await invoice("2023-05", "E-5", { atlas: 1 }),
      await invoice("2023-06", "E-6", { atlas: 1 }),
    ];
    autoSend("false");
    await accept(first);
    expect(await prisma.quickSend.count({ where: { memberId: ids.member } })).toBe(0);

    autoSend("true");
    await accept(second);
    expect(await row()).toMatchObject({ kind: "INVOICE", documentKey: "E-6", status: "PENDING" });
    // An acceptance that is refused leaves nothing behind.
    await expect(accept(second)).rejects.toThrow();
    await prisma.quickSend.deleteMany({ where: { memberId: ids.member } });
    await expect(accept(first)).rejects.toThrow();
    expect(await prisma.quickSend.count({ where: { memberId: ids.member } })).toBe(0);
  });

  it("only divides one that came from NAV, on a new cost type for the new project", async () => {
    const item = add("e - 6", [line(40_000, null)], { incomplete: true });
    await accepted("2023-06", "E-6", { atlas: 3, vega: 1 });
    expect(await tick()).toMatchObject({ sent: 1 });
    expect(booked(item)).toEqual({ Qatlas: [30_000, 8_100], Qvega: [10_000, 2_700] });
    expect(quick.items).toHaveLength(1);
    expect(quick.writes).toEqual([
      "POST /2/expense-types/create/",
      `PATCH /2/expenses/${item.id}/update/`,
    ]);
    expect(getObject).not.toHaveBeenCalled();
    const pairing = await prisma.quickProjectPairing.findUniqueOrThrow({
      where: { projectId: ids.vega },
      select: { costType: { select: { name: true, quickId: true } } },
    });
    expect(pairing.costType).toEqual({ name: "Qvega", quickId: quick.types[1]!.id });
    // Neither the number nor an amount is in the log.
    const log = JSON.stringify(
      await prisma.auditLog.findMany({ where: { action: { startsWith: "quick_" } } }),
    );
    expect(log).not.toMatch(/E-6|40000|30000/);
  });

  it("uploads one that is not there, and divides it once QUiCK has read it", async () => {
    await accepted("2023-06", "E-6", { atlas: 3, vega: 1 });
    expect(await tick()).toMatchObject({ retrying: 1 });
    expect(await row()).toMatchObject({ status: "PENDING", lastError: "not_read_yet" });
    const [item] = quick.items as [Item];
    item.lines = [line(40_000, null)];
    expect(await tick(1)).toMatchObject({ sent: 1 });
    expect(booked(item)).toEqual({ Qatlas: [30_000, 8_100], Qvega: [10_000, 2_700] });
    expect(item).toMatchObject({ partner: PARTNER, invoice_number: "E-6" });
    expect(quick.writes.filter((write) => write.includes("/expenses/create/"))).toHaveLength(1);

    // Asked again, there is nothing to change.
    const writes = quick.writes.length;
    const { id } = await prisma.contractorInvoice.findFirstOrThrow({
      where: { invoiceNumber: "E-6", timesheet: { contractorMemberId: ids.member } },
    });
    await requestInvoiceSend(id, { actorMemberId: ids.admin }, { ...deps, now });
    expect(await tick()).toMatchObject({ sent: 1 });
    expect(quick.writes).toHaveLength(writes);
  });

  describe("when QUiCK does not read the amount", () => {
    const text = "Invoice date: 5 July 2023\nDue date: 20 July 2023\nTotal: 40,000.00 EUR";
    const reading = (own: string) => ({
      ...deps,
      readFile: async () => ({ text: own, isWhole: true }),
    });
    const blank = (type: number | null) =>
      line(0, type, {
        ...{ net_amount: null, vat_amount: null, gross_amount: null },
        vat: { id: 60, name: "0%", percent: 0 },
      });
    const tickWith = (minutesLater: number, own = text) => {
      now = new Date(now.getTime() + minutesLater * MINUTE);
      return processQuickSends({ now, deps: reading(own) });
    };
    /** Uploaded, and QUiCK knows the partner, the number and the last cost types, but no amount. */
    const uploaded = async () => {
      quick.types.push({ id: 2, name: "Qvega" });
      quick.rates = [["2023-06-27", "370,05"]];
      await accepted("2023-06", "E-6", { atlas: 3, vega: 1 }, "EUR");
      expect(await tickWith(0)).toMatchObject({ retrying: 1 });
      const [item] = quick.items as [Item];
      Object.assign(item, { partner: PARTNER, invoice_number: "E-6", currency: EUR });
      item.lines = [blank(2), blank(1)];
      return item;
    };

    it("waits for it first, and then fills in the split, the days and the rate", async () => {
      const item = await uploaded();
      await tickWith(1);
      await tickWith(5);
      expect(await row()).toMatchObject({ lastError: "not_read_yet" });
      expect(quick.writes).toEqual(["POST /2/expenses/create/"]);

      expect(await tickWith(15)).toMatchObject({ sent: 1 });
      expect(booked(item)).toEqual({ Qatlas: [30_000, 0], Qvega: [10_000, 0] });
      expect(item.details).toEqual({
        ...{ issued_at: "2023-07-05T12:00:00Z", due_at: "2023-07-20T12:00:00Z" },
        // No day of the work is on it, so the last one of the month, with the last rate before that.
        ...{ fulfilled_at: "2023-06-28T12:00:00Z" },
        ...{ exchange_rate: "370.05", exchange_date: "2023-06-28" },
      });
      expect(quick.items).toHaveLength(1);
    });

    it("takes the total of an invoice whose hours are rounded to two decimals", async () => {
      quick.types.push({ id: 2, name: "Qvega" });
      quick.rates = [["2023-06-27", "370,05"]];
      // 65 minutes, 1.08 hours on the invoice: 10 800 there, and 10 833.33 on the timesheet.
      await accepted("2023-06", "E-6", { atlas: 3, vega: 65 / 60 }, "EUR");
      await tickWith(0);
      const [item] = quick.items as [Item];
      Object.assign(item, { partner: PARTNER, invoice_number: "E-6", currency: EUR });
      item.lines = [blank(2), blank(1)];

      await tickWith(21, "Total: 40,700.00 EUR");
      expect(await row()).toMatchObject({ status: "PENDING", lastError: "details_missing" });
      expect(await tickWith(60, "Total: 40,800.00 EUR")).toMatchObject({ sent: 1 });
      expect(booked(item)).toEqual({ Qatlas: [29_975.51, 0], Qvega: [10_824.49, 0] });
    });

    it("enters 15 days when the invoice does not say when to pay, but not for a scan", async () => {
      const own = "Invoice date: 5 July 2023\nTotal: 40,000.00 EUR";
      const item = await uploaded();
      await tickWith(21, own);
      expect(item.details).toMatchObject({ due_at: "2023-07-20T12:00:00Z" });

      for (const rest of [{ isWhole: false }, { isWhole: true, isPicture: true }]) {
        await cleanDocuments({ keepPairing: true });
        Object.assign(quick, { items: [], types: quick.types.slice(0, 1) });
        const scan = await uploaded();
        now = new Date(now.getTime() + 21 * MINUTE);
        const readFile = async () => ({ text: own, ...rest });
        expect(await processQuickSends({ now, deps: { ...deps, readFile } })).toMatchObject({
          sent: 1,
        });
        expect(scan.details).toMatchObject({ issued_at: "2023-07-05T12:00:00Z" });
        expect(scan.details).not.toHaveProperty("due_at");
      }
    });

    /** The due date for all three, with the rate of that day. */
    const misread = {
      ...{ issued_at: "2023-07-20", due_at: "2023-07-20", fulfilled_at: "2023-07-20" },
      ...{ exchange_rate: "380.00", exchange_date: "2023-07-20" },
    };
    const right = {
      ...{ issued_at: "2023-07-05T12:00:00Z", due_at: "2023-07-20" },
      ...{ fulfilled_at: "2023-06-28T12:00:00Z" },
      ...{ exchange_rate: "370.05", exchange_date: "2023-06-28" },
    };
    const readByQuick = async () => {
      const item = await uploaded();
      item.lines = [line(40_000, 2, { vat: { id: 60, name: "0%", percent: 0 }, vat_amount: "0" })];
      item.details = { ...misread };
      return item;
    };

    it("corrects the days QUiCK misread, and the rate with them, but only once", async () => {
      const item = await readByQuick();
      expect(await tickWith(1)).toMatchObject({ sent: 1 });
      expect(booked(item)).toEqual({ Qatlas: [30_000, 0], Qvega: [10_000, 0] });
      expect(item.details).toEqual(right);

      // What stands there after that was entered by somebody.
      item.details = { ...misread };
      const { id } = await prisma.contractorInvoice.findFirstOrThrow({
        where: { invoiceNumber: "E-6", timesheet: { contractorMemberId: ids.member } },
      });
      await requestInvoiceSend(id, { actorMemberId: ids.admin }, { ...deps, now });
      expect(await tickWith(1)).toMatchObject({ sent: 1 });
      expect(item.details).toEqual(misread);
    });

    it("leaves the misread days until the right rate is known", async () => {
      const item = await readByQuick();
      quick.rates = null;
      await tickWith(1);
      expect(await row()).toMatchObject({ status: "PENDING", lastError: "rate_unavailable" });
      expect(booked(item)).toEqual({ Qatlas: [30_000, 0], Qvega: [10_000, 0] });
      expect(item.details).toEqual(misread);

      quick.rates = [["2023-06-27", "370,05"]];
      expect(await tickWith(60)).toMatchObject({ sent: 1 });
      expect(item.details).toEqual(right);
    });

    it("does not correct a day by a scan", async () => {
      const item = await readByQuick();
      now = new Date(now.getTime() + MINUTE);
      const readFile = async () => ({ text, isWhole: true, isPicture: true });
      expect(await processQuickSends({ now, deps: { ...deps, readFile } })).toMatchObject({
        sent: 1,
      });
      expect(item.details).toEqual(misread);
    });

    it("writes nothing while the VAT is not clear, and all but the rate while MNB does not answer", async () => {
      const item = await uploaded();
      await tickWith(21, "Net: 40,000.00 EUR, total: 48,400.00 EUR");
      expect(await row()).toMatchObject({ status: "PENDING", lastError: "details_missing" });
      expect(quick.writes).toEqual(["POST /2/expenses/create/"]);
      quick.rates = null;
      await tickWith(60);
      expect(await row()).toMatchObject({ status: "PENDING", lastError: "rate_unavailable" });
      expect(booked(item)).toEqual({ Qatlas: [30_000, 0], Qvega: [10_000, 0] });
      expect(item.details).toMatchObject({ fulfilled_at: "2023-06-28T12:00:00Z" });
      expect(item.details).not.toHaveProperty("exchange_rate");

      quick.rates = [["2023-06-28", "371,00"]];
      expect(await tickWith(180)).toMatchObject({ sent: 1 });
      expect(item.details).toMatchObject({ exchange_rate: "371.00" });
    });

    it("leaves an empty one of somebody else alone", async () => {
      add("E-6", [blank(1)], { currency: EUR });
      await accepted("2023-06", "E-6", { atlas: 4 }, "EUR");
      await tickWith(0);
      await tickWith(60);
      expect(await row()).toMatchObject({ lastError: "not_read_yet" });
      expect(quick.writes).toEqual([]);
    });
  });

  it("adds up the months of one invoice, and waits until the last one is accepted", async () => {
    const item = add("E-6", [line(60_000, 1)]);
    await accepted("2023-05", "E-6", { atlas: 2 });
    // Uploaded only: its hours do not count yet.
    const second = await invoice("2023-06", "e-6", { atlas: 1, vega: 3 });
    await tick();
    expect(await row()).toMatchObject({ status: "PENDING", lastError: "amount_differs" });
    expect(quick.writes).toEqual([]);
    await accept(second);
    expect(await tick()).toMatchObject({ sent: 1 });
    expect(booked(item)).toEqual({ Qatlas: [30_000, 8_100], Qvega: [30_000, 8_100] });
    expect(await prisma.quickSend.count({ where: { memberId: ids.member } })).toBe(1);
  });

  it("never changes a checked item, but says when it is divided in another way", async () => {
    const item = add("E-6", [line(40_000, 1)], { checked: true });
    await accepted("2023-06", "E-6", { atlas: 3, vega: 1 });
    expect(await tick()).toMatchObject({ skipped: 1 });
    expect(await row()).toMatchObject({ status: "SKIPPED", lastError: "locked_differs" });

    item.lines = [line(40_000, 1)];
    await cleanDocuments({ keepPairing: true });
    await accepted("2023-06", "E-6", { atlas: 4 });
    expect(await tick()).toMatchObject({ skipped: 1 });
    expect(await row()).toMatchObject({ status: "SKIPPED", lastError: null });
    expect(quick.writes).toEqual([]);
  });

  it.each([
    ["excluded", () => add("E-6", [line(40_000, 1)], { excluded: true })],
    ["excluded", () => add("E-6", [line(40_000, 1)], { excluded: true, incomplete: true })],
    ["several_items", () => [1, 2].map(() => add("E-6", [line(40_000, 1)]))],
    ["amount_differs", () => add("E-6", [line(50_000, 1)])],
    [
      "mixed_vat",
      () => add("E-6", [line(20_000, 9), line(20_000, 9, { vat: { id: 5, name: "5%" } })]),
    ],
    // The same invoice under no partner, another one, or with another sign in its number.
    ["details_differ", () => add("E-6", [], { partner: null, incomplete: true })],
    ["details_differ", () => add("E-6", [line(40_000, 1)], { partner: 99 })],
    ["details_differ", () => add("E/6", [line(40_000, 1)])],
  ])("leaves it to a person: %s", async (code, prepare) => {
    prepare();
    const before = structuredClone(quick.items);
    await accepted("2023-06", "E-6", { atlas: 4 });
    await tick();
    expect(await row()).toMatchObject({ status: "PENDING", lastError: code });
    expect(quick.writes).toEqual([]);
    expect(quick.items).toEqual(before);
  });

  describe("when it may be there already", () => {
    /** Uploaded there by hand, and QUiCK has not read a number from it yet. */
    const unread = (file: string | null, rest: Partial<Item> = {}) =>
      add(null, [], { partner: null, incomplete: true, file, ...rest });
    const uploads = () => quick.writes.filter((write) => write.includes("/expenses/create/"));
    const decide = (invoiceId: string, expenseId: number, isSame: boolean) =>
      decideQuickSuspect(
        { invoiceId, expenseId, isSame },
        { actorMemberId: ids.admin },
        { ...deps, now },
      );

    it.each([
      ["the same file", "%PDF-test", {}],
      ["another file of the same invoice", paper("E-6"), {}],
      ["the same file under the right partner", "%PDF-test", { partner: PARTNER }],
    ])("takes %s that has no number yet", async (_name, file, rest) => {
      const item = unread(file, rest);
      await accepted("2023-06", "E-6", { atlas: 4 });
      await tick();
      expect(await row()).toMatchObject({ expenseId: item.id, lastError: "not_read_yet" });
      item.lines = [line(40_000, null)];
      expect(await tick(1)).toMatchObject({ sent: 1 });
      expect(item).toMatchObject({ partner: PARTNER, invoice_number: "E-6" });
      expect(uploads()).toEqual([]);
    });

    it.each([
      ["from somebody else", "Other Kft., Vevő: @OUR-COMPANY, X-1, 9 000 Ft", {}],
      ["of another partner", "?", { partner: 99 }],
      ["that says it is not ours by its amount", null, { lines: [] }],
    ])("uploads next to a file %s", async (_name, file, rest) => {
      const item = unread(file, rest);
      if (file === null) item.lines = [line(9_000, null)];
      await accepted("2023-06", "E-6", { atlas: 4 });
      await tick();
      expect(uploads()).toHaveLength(1);
    });

    it.each([
      ["maybe_there", "that cannot be read", () => unread("?")],
      ["maybe_there", "without a file and an amount", () => unread(null)],
      ["maybe_there", "with another number on it", () => unread(paper("E-7"))],
      [
        "maybe_there",
        "of the same amount under another number",
        () => add("E-66", [line(40_000, 1)], { file: paper("E-66") }),
      ],
      [
        "number_differs",
        "with a mistyped number",
        () => add("E-G", [line(40_000, 1)], { file: paper("E-6") }),
      ],
      [
        "number_differs",
        "with a misread number and no amount yet",
        () => add("E-G", [], { incomplete: true, file: "%PDF-test" }),
      ],
      ["maybe_there", "taken out of the accounting", () => unread("?", { excluded: true })],
    ])("asks an admin: %s, an item %s", async (code, _name, prepare) => {
      const item = prepare();
      const before = structuredClone(quick.items);
      await accepted("2023-06", "E-6", { atlas: 4 });
      await tick();
      expect(await row()).toMatchObject({
        ...{ status: "PENDING", lastError: code, suspectExpenseId: item.id, expenseId: null },
      });
      expect(quick.writes).toEqual([]);
      expect(quick.items).toEqual(before);
    });

    it("does not ask about other invoices of the same amount that are known here", async () => {
      add("E-5", [line(40_000, 1)], { file: paper("E-5") });
      await accepted("2023-05", "E-5", { atlas: 4 });
      await accepted("2023-06", "E-6", { atlas: 4 });
      await tick();
      expect(uploads()).toHaveLength(1);
    });

    it("asks about the number of a rejected one, which may be this one corrected", async () => {
      const item = add("E-5", [line(40_000, 1)]);
      const { invoiceId } = await invoice("2023-05", "E-5", { atlas: 4 });
      await prisma.contractorInvoice.update({
        where: { id: invoiceId },
        data: { status: "REJECTED" },
      });
      await accepted("2023-06", "E-6", { atlas: 4 });
      await tick();
      expect(await row()).toMatchObject({ suspectExpenseId: item.id });
    });

    it("divides the one an admin confirms, keeps its number, and lists it no more", async () => {
      const item = add("E-G", [line(40_000, null)], { file: paper("E-6") });
      const { invoiceId } = await accepted("2023-06", "E-6", { atlas: 3, vega: 1 });
      await tick();
      const listed = async () =>
        (await getQuickMissingInvoices("2023-07-20", deps)).invoices!.filter(
          ({ memberId }) => memberId === ids.member,
        );
      expect(await listed()).toMatchObject([
        {
          reason: "not_found",
          suspect: { expenseId: item.id, invoiceNumber: "E-G", amount: "40000.00" },
        },
      ]);

      await decide(invoiceId, item.id, true);
      expect(await tick()).toMatchObject({ sent: 1 });
      expect(booked(item)).toEqual({ Qatlas: [30_000, 8_100], Qvega: [10_000, 2_700] });
      expect(item.invoice_number).toBe("E-G");
      expect(uploads()).toEqual([]);
      expect(await listed()).toEqual([]);
      const logged = await prisma.auditLog.findFirstOrThrow({
        where: { action: "quick_send.item_confirmed" },
      });
      expect(logged).toMatchObject({ actorMemberId: ids.admin, targetId: invoiceId });
      expect(JSON.stringify(logged.after)).not.toMatch(/E-6|E-G|40000/);
    });

    it("asks about each one once, and uploads when all are ruled out", async () => {
      const items = [
        unread("?"),
        add("E/6", [line(40_000, 1)]),
        add("E-66", [line(40_000, 1)], { file: paper("E-66") }),
      ];
      const { invoiceId } = await accepted("2023-06", "E-6", { atlas: 4 });
      const asked: (number | null)[] = [];
      for (let round = 0; round < items.length; round += 1) {
        await tick();
        const { suspectExpenseId } = await row();
        asked.push(suspectExpenseId);
        expect(uploads()).toEqual([]);
        await decide(invoiceId, suspectExpenseId!, false);
      }
      expect(asked.sort()).toEqual(items.map(({ id }) => id).sort());
      await tick();
      expect(uploads()).toHaveLength(1);
      expect(await row()).toMatchObject({ suspectExpenseId: null, isOwnUpload: true });
    });

    it("asks about one whose file is gone", async () => {
      const item = unread("x");
      await accepted("2023-06", "E-6", { atlas: 4 });
      const gone = (async (input: string | URL | Request, init?: RequestInit) =>
        String(input).includes("/file/")
          ? new Response(null, { status: 404 })
          : answer(input, init)) as unknown as typeof fetch;
      await processQuickSends({ now, deps: { ...deps, fetch: gone } });
      expect(await row()).toMatchObject({ lastError: "maybe_there", suspectExpenseId: item.id });
    });

    it("gives one item to one invoice only", async () => {
      const item = unread("?");
      const may = await accepted("2023-05", "E-5", { atlas: 4 });
      const june = await accepted("2023-06", "E-6", { atlas: 4 });
      await tick();
      const rows = () =>
        prisma.quickSend.findMany({
          where: { memberId: ids.member },
          orderBy: { documentKey: "asc" },
        });
      expect((await rows()).map((send) => send.suspectExpenseId)).toEqual([item.id, item.id]);

      await decide(may.invoiceId, item.id, true);
      // Not asked any more, and an answer from a page that is still open is refused.
      expect((await rows())[1]).toMatchObject({ suspectExpenseId: null, nextAttemptAt: now });
      await expect(decide(june.invoiceId, item.id, true)).rejects.toMatchObject({
        code: "not_found",
      });
      await tick();
      expect(uploads()).toHaveLength(1);
      const [first, second] = await rows();
      expect(first!.expenseId).toBe(item.id);
      expect(second!.expenseId).not.toBe(item.id);
    });

    it("lets a wrong confirmation be taken back", async () => {
      const item = unread("?");
      const { invoiceId } = await accepted("2023-06", "E-6", { atlas: 4 });
      await tick();
      await decide(invoiceId, item.id, true);
      item.lines = [line(9_000, null)];
      const before = structuredClone(item);
      await tick();
      expect(await row()).toMatchObject({
        ...{ lastError: "amount_differs", suspectExpenseId: item.id },
      });
      await decide(invoiceId, item.id, false);
      await tick();
      expect(uploads()).toHaveLength(1);
      expect(item).toEqual(before);
      expect(await row()).toMatchObject({ confirmedExpenseId: null, isOwnUpload: true });
    });

    it("refuses an answer about an item that is not in question any more", async () => {
      const item = unread("?");
      const { invoiceId } = await accepted("2023-06", "E-6", { atlas: 4 });
      await tick();
      await expect(decide(invoiceId, item.id + 1, false)).rejects.toMatchObject({
        code: "not_found",
      });
      await decide(invoiceId, item.id, false);
      await expect(decide(invoiceId, item.id, true)).rejects.toMatchObject({ code: "not_found" });
      expect(await row()).toMatchObject({ otherExpenseIds: [item.id], confirmedExpenseId: null });
    });

    it("finds its own upload when the answer to it was lost", async () => {
      await accepted("2023-06", "E-6", { atlas: 4 });
      const { id } = await row();
      await prisma.quickSend.update({ where: { id }, data: { uploadStartedAt: now } });
      const item = unread("%PDF-test");
      await tick();
      expect(await row()).toMatchObject({ expenseId: item.id });
      expect(uploads()).toEqual([]);
    });

    it("uploads nothing while a file cannot be fetched", async () => {
      unread("x");
      await accepted("2023-06", "E-6", { atlas: 4 });
      const failing = (async (input: string | URL | Request, init?: RequestInit) =>
        String(input).includes("/file/")
          ? new Response(null, { status: 503 })
          : answer(input, init)) as unknown as typeof fetch;
      await processQuickSends({ now, deps: { ...deps, fetch: failing } });
      expect(await row()).toMatchObject({ lastError: "unavailable", uploadStartedAt: null });
      expect(quick.writes).toEqual([]);
    });
  });

  describe("with a bank account number for its number", () => {
    const ACCOUNT = "11111111-11111111-11111111";
    const correct = (
      { invoiceId }: { invoiceId: string },
      to: string,
      { from = ACCOUNT, isShared = false } = {},
    ) => correctInvoiceNumber({ invoiceId, from, to, isShared }, { actorMemberId: ids.admin }, now);
    const listed = async () =>
      (await getQuickMissingInvoices("2023-07-20", deps)).invoices!.filter(
        ({ memberId }) => memberId === ids.member,
      );
    const numbers = async () =>
      (
        await prisma.contractorInvoice.findMany({
          where: { timesheet: { contractorMemberId: ids.member } },
          orderBy: { timesheet: { periodStart: "asc" } },
        })
      ).map(({ invoiceNumber }) => invoiceNumber);

    it.each([ACCOUNT, "no-invoice"])("never sends %j", async (number) => {
      const { invoiceId } = await accepted("2023-06", number, { atlas: 4 });
      await tick();
      expect(await row()).toMatchObject({ status: "PENDING", lastError: "invalid_number" });
      expect(quick.writes).toEqual([]);
      await expect(
        requestInvoiceSend(invoiceId, { actorMemberId: ids.admin }, deps),
      ).rejects.toMatchObject({ code: "invalid_number" });
      expect(await listed()).toMatchObject([{ hasUsableNumber: false, canSend: false }]);
    });

    it("takes two invoices off the list that had the same one, without a write", async () => {
      autoSend("false");
      add("E-5", [line(10_000, 1)]);
      add("E-6", [line(40_000, 1)]);
      const may = await accepted("2023-05", ACCOUNT, { atlas: 1 });
      const june = await accepted("2023-06", ACCOUNT, { atlas: 4 });
      expect(await listed()).toHaveLength(2);
      expect(await correct(may, " E-5 ")).toEqual({ sharedWith: [] });
      expect(await listed()).toMatchObject([{ month: "2023-06" }]);
      await correct(june, "E-6");
      expect(await listed()).toEqual([]);
      expect(await numbers()).toEqual(["E-5", "E-6"]);
      expect(quick.writes).toEqual([]);
      expect(
        await prisma.auditLog.findFirstOrThrow({
          where: { action: "invoice.number_corrected", targetId: may.invoiceId },
        }),
      ).toMatchObject({
        ...{ actorMemberId: ids.admin, before: { invoiceNumber: ACCOUNT } },
        after: { invoiceNumber: "E-5", timesheetId: may.timesheetId },
      });
    });

    it("goes on with one that waited to be sent", async () => {
      const item = add("E-6", [line(40_000, null)]);
      const { invoiceId } = await accepted("2023-06", ACCOUNT, { atlas: 4 });
      await tick();
      const { id } = await row();
      await prisma.quickSend.update({ where: { id }, data: { otherExpenseIds: [item.id] } });
      await correct({ invoiceId }, "E-6");
      expect(await row()).toMatchObject({
        ...{ id, documentKey: "E-6", status: "PENDING", lastError: null, otherExpenseIds: [] },
      });
      expect(await tick()).toMatchObject({ sent: 1 });
      expect(booked(item)).toEqual({ Qatlas: [40_000, 10_800] });
      expect(quick.writes).not.toContain("POST /2/expenses/create/");
    });

    it("lets go of the item that was found by the wrong number", async () => {
      add("E-5", [line(70_000, 1)]);
      const item = add("E-6", [line(40_000, 1)]);
      const { invoiceId } = await accepted("2023-06", "E-5", { atlas: 4 });
      await tick();
      expect(await row()).toMatchObject({ lastError: "amount_differs" });
      await correct({ invoiceId }, "E-6", { from: "E-5" });
      expect(await tick()).toMatchObject({ sent: 1 });
      expect(await row()).toMatchObject({ documentKey: "E-6", expenseId: item.id });

      // One that is done is forgotten, and nothing is sent without being asked for.
      await correct({ invoiceId }, "E-7", { from: "E-6" });
      expect(await prisma.quickSend.count({ where: { memberId: ids.member } })).toBe(0);
    });

    it("keeps its own upload", async () => {
      const { invoiceId } = await accepted("2023-06", "E-5", { atlas: 4 });
      await tick();
      const { expenseId } = await row();
      await correct({ invoiceId }, "E-6", { from: "E-5" });
      expect(await row()).toMatchObject({ documentKey: "E-6", expenseId, isOwnUpload: true });
      await tick();
      expect(quick.writes).toEqual(["POST /2/expenses/create/"]);
    });

    it("leaves the send to the other month that still has the number", async () => {
      const may = await accepted("2023-05", ACCOUNT, { atlas: 1 });
      await accepted("2023-06", ACCOUNT, { atlas: 4 });
      await correct(may, "E-5");
      expect(await row()).toMatchObject({ documentKey: ACCOUNT });
    });

    it("asks before two months share a number", async () => {
      await accepted("2023-05", "E-5", { atlas: 1 });
      const june = await accepted("2023-06", ACCOUNT, { atlas: 4 });
      expect(await correct(june, "e-5")).toEqual({ sharedWith: ["2023-05"] });
      expect(await numbers()).toEqual(["E-5", ACCOUNT]);
      expect(await correct(june, "E-5", { isShared: true })).toEqual({ sharedWith: [] });
      expect(await numbers()).toEqual(["E-5", "E-5"]);
    });

    it("refuses another wrong one, and a page that is out of date", async () => {
      const june = await accepted("2023-06", ACCOUNT, { atlas: 4 });
      for (const to of [ACCOUNT, "none", "", `E-${"6".repeat(120)}`]) {
        await expect(correct(june, to)).rejects.toMatchObject({ code: "invalid_number" });
      }
      await expect(correct(june, "E-6", { from: "E-1" })).rejects.toMatchObject({
        code: "not_found",
      });
      const july = await invoice("2023-07", ACCOUNT, { atlas: 4 });
      await expect(correct(july, "E-7")).rejects.toMatchObject({ code: "not_found" });
      expect(await numbers()).toEqual([ACCOUNT, ACCOUNT]);
    });

    it("suggests what is in QUiCK, first of all what is on the PDF too", async () => {
      add("E-5", [line(40_000, 1)]);
      add("E-6", [line(40_000, 1)]);
      add("E-7", [line(70_000, 1)]);
      add("X-6", [line(40_000, 1)], { partner: 99 });
      add(ACCOUNT, [line(40_000, 1)]);
      await accepted("2023-05", "E-5", { atlas: 4 });
      const { invoiceId } = await accepted("2023-06", ACCOUNT, { atlas: 4 });
      const suggest = (text: string, rest: Partial<typeof deps> = {}) =>
        suggestInvoiceNumbers(invoiceId, {
          ...{ ...deps, ...rest },
          readFile: async () => ({ text, isWhole: true }),
        });
      const inQuick = { amount: "40000.00", currencyCode: "HUF" };

      expect(await suggest("Számla sorszáma: E-9")).toEqual([
        { invoiceNumber: "E-6", isOnPdf: false, inQuick },
        { invoiceNumber: "E-9", isOnPdf: true, inQuick: null },
      ]);
      expect(await suggest("Számla sorszáma: E-7")).toEqual([
        { invoiceNumber: "E-7", isOnPdf: true, inQuick: { ...inQuick, amount: "70000.00" } },
      ]);
      // Without QUiCK there is still the PDF, and without both it can be typed in.
      const down = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
      expect(await suggest("Számla sorszáma: E-7", { fetch: down })).toEqual([
        { invoiceNumber: "E-7", isOnPdf: true, inQuick: null },
      ]);
      expect(await suggest("", { fetch: down })).toEqual([]);
    });
  });

  it("uploads next to the invoice of somebody else with the same number", async () => {
    add("E-6", [line(70_000, 1)], { partner: 99 });
    await accepted("2023-06", "E-6", { atlas: 4 });
    await tick();
    expect(quick.writes).toEqual(["POST /2/expenses/create/"]);
  });

  it("does not guess a partner or an internal project", async () => {
    await prisma.quickMemberPairing.deleteMany({ where: { memberId: ids.member } });
    await accepted("2023-06", "E-6", { internal: 4 });
    await tick();
    expect(await row()).toMatchObject({ lastError: "partner_unpaired" });
    await prisma.quickMemberPairing.create({
      data: { memberId: ids.member, partnerId: PARTNER, partnerName: "x" },
    });
    await tick(1);
    expect(await row()).toMatchObject({ lastError: "project_unpaired" });
    expect(quick.writes).toEqual([]);
  });

  it("does not make a second type for a client that may be there under a longer name", async () => {
    quick.types.push({ id: 2, name: "Qvega - Example Ltd." });
    await accepted("2023-06", "E-6", { vega: 4 });
    await tick();
    expect(await row()).toMatchObject({ lastError: "project_unpaired" });
    expect(quick.writes).toEqual([]);

    // With exactly the same name there is nothing to ask.
    quick.types.push({ id: 3, name: "QVEGA" });
    const item = add("E-6", [line(40_000, null)]);
    expect(await tick(5)).toMatchObject({ sent: 1 });
    expect(item.lines[0]!.expense_type).toBe(3);
  });

  it("lets an admin ask for one, but not for a cancellation or one that is not accepted", async () => {
    autoSend("false");
    const { invoiceId, timesheetId } = await invoice("2023-06", "E-6", { atlas: 4 });
    const ask = () => requestInvoiceSend(invoiceId, { actorMemberId: ids.admin }, { ...deps, now });
    await expect(ask()).rejects.toMatchObject({ code: "not_found" });
    await accept({ invoiceId, timesheetId });
    await expect(
      requestInvoiceSend(invoiceId, { actorMemberId: ids.admin }, { env: {} }),
    ).rejects.toMatchObject({ code: "not_configured" });
    await ask();
    expect(await row()).toMatchObject({ status: "PENDING", documentKey: "E-6" });
    const logged = await prisma.auditLog.findFirstOrThrow({
      where: { action: "quick_send.requested" },
    });
    expect(logged).toMatchObject({ actorMemberId: ids.admin, targetId: invoiceId });
    expect(JSON.stringify(logged.after)).not.toMatch(/E-6|40000/);

    await prisma.contractorInvoice.update({
      where: { id: invoiceId },
      data: { role: "CANCELLATION" },
    });
    await expect(ask()).rejects.toMatchObject({ code: "not_found" });
    expect(await tick()).toMatchObject({ skipped: 1 });
    expect(quick.writes).toEqual([]);
  });

  it("keys the queue like the search does", () => {
    expect(invoiceNumberKey("e – 6")).toBe("E-6");
  });

  async function cleanDocuments({ keepPairing = false } = {}) {
    const contractor = { email: { endsWith: "@quick-invoice-test.example" } };
    await prisma.quickSend.deleteMany({ where: { member: contractor } });
    await prisma.contractorInvoice.deleteMany({ where: { timesheet: { contractor } } });
    await prisma.document.deleteMany({ where: { owner: contractor } });
    await prisma.timesheet.updateMany({ where: { contractor }, data: { currentRevisionId: null } });
    await prisma.timesheet.deleteMany({ where: { contractor } });
    await prisma.timeEntry.deleteMany({ where: { member: contractor } });
    await prisma.auditLog.deleteMany({
      where: {
        OR: ["quick_", "invoice.number_"].map((start) => ({ action: { startsWith: start } })),
      },
    });
    if (keepPairing) return;
    await prisma.quickMemberPairing.deleteMany({ where: { member: contractor } });
    await prisma.quickProjectPairing.deleteMany({
      where: { project: { slug: { startsWith: "quick-invoice-test-" } } },
    });
    await prisma.quickCostType.deleteMany({
      where: {
        OR: ["qatlas", "qvega"].map((name) => ({
          name: { startsWith: name, mode: "insensitive" as const },
        })),
      },
    });
  }
  async function cleanUp() {
    await cleanDocuments();
    const contractor = { email: { endsWith: "@quick-invoice-test.example" } };
    await prisma.projectAssignment.deleteMany({ where: { member: contractor } });
    await prisma.project.deleteMany({ where: { slug: { startsWith: "quick-invoice-test-" } } });
    await prisma.contractorProfile.deleteMany({ where: { member: contractor } });
    await prisma.member.deleteMany({ where: contractor });
    await prisma.quickSettings.deleteMany();
  }
});
