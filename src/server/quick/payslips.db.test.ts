// @vitest-environment node
/**
 * Payslips on their way to QUiCK, on a real Postgres and against a QUiCK that only exists here: it
 * keeps items, answers over HTTP like the real one, and logs what was written. Runs with
 * `pnpm test:db`. June 2023 is before everything the seed writes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/src/server/leave/holidays", () => ({
  getHolidayCoverage: vi.fn(async () => ({ holidays: [], missingYears: [] })),
}));

import { prisma } from "@/src/server/db/client";
import { deletePayslip, uploadPayslip } from "@/src/server/payslips";
import { buildSyntheticPayslipPdf } from "@/src/server/payslips/synthetic-payslip-pdf";
import type { ObjectStorage } from "@/src/server/storage";

import { approvePayslip, getPayslipSplit, getQuickPayslips, saveQuickPairing } from ".";
import { processQuickSends } from "./sends";

const MINUTE = 60_000;
const MONTH = "2023-06";
const TODAY = "2023-07-05";
const HUF = { id: 4, name: "HUF" };
const PARTNER = 91;
const ZERO_VAT = 60;

type Line = {
  id: number;
  expense_type: number | null;
  net_amount: string | null;
  vat_amount: string | null;
  gross_amount: string | null;
  vat: number | null;
  tags: number[];
};
type Item = {
  id: number;
  partner: number | null;
  invoice_number: string | null;
  excluded: boolean;
  incomplete: boolean;
  checked: boolean;
  filename: string;
  currency: typeof HUF | null;
  fulfilled_at: string | null;
  due_at: string | null;
  payment_method: string | null;
  tags: number[];
  lines: Line[];
};
let quick: { types: { id: number; name: string }[]; items: Item[]; writes: string[]; id: number };

const line = (amount: number | null, type: number | null, rest: Partial<Line> = {}): Line => {
  const net = amount === null ? null : amount.toFixed(2);
  return {
    ...{ id: quick.id++, expense_type: type, net_amount: net, gross_amount: net, tags: [] },
    ...{ vat_amount: net === null ? null : "0.00", vat: ZERO_VAT, ...rest },
  };
};
const add = (invoice_number: string | null, lines: Line[], rest: Partial<Item> = {}) => {
  const item: Item = {
    ...{ id: quick.id++, partner: PARTNER, invoice_number, lines, filename: "scan.pdf" },
    ...{ excluded: false, incomplete: false, checked: false, currency: HUF, tags: [] },
    ...{ fulfilled_at: null, due_at: null, payment_method: null, ...rest },
  };
  quick.items.push(item);
  return item;
};
const detail = (item: Item) => ({
  ...{ id: item.id, invoice_number: item.invoice_number, currency: item.currency },
  partner: item.partner && { id: item.partner, name: "x" },
  excluded_from_accounting: item.excluded,
  ...{ fulfilled_at: item.fulfilled_at, due_at: item.due_at },
  payment_method: item.payment_method,
  tags: item.tags.map((id) => ({ id })),
  assignments: item.lines.map((own) => ({
    ...own,
    expense_type: own.expense_type && { id: own.expense_type, name: "x" },
    vat: own.vat && { id: own.vat, name: "0%" },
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
  if (init?.method !== "GET") quick.writes.push(`${init?.method} ${pathname}`);

  if (pathname === "/2/expense-types/") return Response.json({ expense_types: quick.types });
  if (pathname === "/2/expense-types/create/") {
    const id = quick.id++;
    quick.types.push({ id, name: body().expense_types[0].name });
    return Response.json({ success_ids: [id], failure_count: 0 });
  }
  if (pathname === "/2/expenses/create/") {
    const [{ filename, content }] = body().expenses;
    expect(Buffer.from(content, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    const { id } = add(null, [], {
      ...{ partner: null, incomplete: true, currency: null, filename },
    });
    return Response.json({ processed: [id] }, { status: 201 });
  }
  if (pathname === "/2/expenses/") {
    const flag = (name: string) => searchParams.get(name) === "true";
    const search = (searchParams.get("search") ?? "").toLowerCase();
    const found = quick.items.filter(
      (item) =>
        item.incomplete === flag("is_incomplete") &&
        item.excluded === flag("is_excluded_from_accounting") &&
        (item.invoice_number ?? "").toLowerCase().includes(search),
    );
    const expenses = found.map((item) => ({
      ...{ id: item.id, partner: item.partner, invoice_number: item.invoice_number },
      ...{ currency: item.currency?.id ?? null, tags: item.tags, assignments: item.lines },
      artifact_filename: item.filename,
    }));
    const results = { currencies: [HUF], expense_types: [], expenses };
    return Response.json({ next: null, results });
  }

  const [, id, isUpdate] = /^\/2\/expenses\/(\d+)\/(update\/)?$/.exec(pathname) ?? [];
  const item = quick.items.find((own) => own.id === Number(id));
  if (!item) return new Response("{}", { status: 404 });
  if (isUpdate) {
    if (item.checked) return new Response("{}", { status: 400 });
    const { assignments, currency, ...change } = body();
    Object.assign(item, change);
    if (currency === HUF.id) item.currency = HUF;
    if (assignments) {
      item.lines = assignments.map((own: Partial<Line>) => ({
        ...{ id: quick.id++, tags: [], vat: null },
        ...item.lines.find((old) => old.id === own.id),
        ...own,
      }));
    }
  }
  return Response.json(detail(item));
};

let pdf = Buffer.alloc(0);
const storage = {
  getObject: vi.fn(async () => ({ body: pdf })),
  putObject: vi.fn(async ({ key }: { key: string }) => ({ bucket: "test", key })),
  deleteObject: vi.fn(async () => undefined),
} as unknown as ObjectStorage;
const deps = {
  env: { QUICK_API_TOKEN: "test" },
  fetch: answer as unknown as typeof fetch,
  storage: () => storage,
};

describe.runIf(process.env.RUN_DB_TESTS === "1")("payslips to QUiCK in Postgres", () => {
  const ids = { admin: "", member: "", payslip: "", atlas: "", vega: "" };
  const actor = () => ({ actorMemberId: ids.admin });
  let now = new Date("2023-07-05T10:00:00Z");
  const tick = (minutesLater = 0) => {
    now = new Date(now.getTime() + minutesLater * MINUTE);
    return processQuickSends({ now, deps });
  };
  const row = () => prisma.quickSend.findFirstOrThrow({ where: { memberId: ids.member } });
  const input = (grossAmount = "880000") => ({
    ...{ payslipId: ids.payslip, grossAmount, today: TODAY },
  });
  const look = (grossAmount?: string) => getPayslipSplit(input(grossAmount), actor(), deps);
  const approve = async (grossAmount?: string) => {
    const { fingerprint } = await look(grossAmount);
    await approvePayslip({ ...input(grossAmount), fingerprint }, actor(), { ...deps, now });
  };
  /** A new cost type may be there before its first item is. */
  const itemWrites = () => quick.writes.filter((write) => !write.includes("/expense-types/"));
  const booked = (item: Item) =>
    Object.fromEntries(
      item.lines.map(({ expense_type, net_amount, vat_amount, vat }) => [
        quick.types.find(({ id }) => id === expense_type)?.name ?? null,
        [Number(net_amount), Number(vat_amount), vat],
      ]),
    );
  const SPLIT = {
    Qpsalaries: [440_000, 0, ZERO_VAT],
    Qpatlas: [220_000, 0, ZERO_VAT],
    Qpvega: [220_000, 0, ZERO_VAT],
  };
  /** What the entries of others look like, and what the ids are read from. */
  const earlier = () =>
    add("tt2305", [line(800_000, 1)], { checked: true, tags: [8], fulfilled_at: "2023-05-31" });

  async function payslip(gross = "880 000") {
    pdf = Buffer.from(
      buildSyntheticPayslipPdf({ name: "Teszt Tekla", header: "2023. június", gross }),
    );
    const { payslipId } = await uploadPayslip(
      {
        ...{ employeeMemberId: ids.member, periodStart: new Date(`${MONTH}-01`) },
        actorMemberId: ids.admin,
        file: {
          ...{ bytes: pdf, originalFilename: "tekla.pdf" },
          ...{ contentType: "application/pdf", byteSize: pdf.byteLength },
        },
      },
      { storage },
    );
    ids.payslip = payslipId;
  }
  async function hours(projectId: string, count: number, date = "05") {
    const key = { memberId: ids.member, projectId };
    const assignment =
      (await prisma.projectAssignment.findFirst({ where: key })) ??
      (await prisma.projectAssignment.create({
        data: { ...key, validFrom: new Date("2023-01-01"), createdByMemberId: ids.admin },
      }));
    await prisma.timeEntry.create({
      data: {
        ...{ ...key, projectAssignmentId: assignment.id, localDate: new Date(`${MONTH}-${date}`) },
        ...{ durationMinutes: count * 60, description: "Db test", source: "FORM" },
        ...{ timezone: "Europe/Budapest" },
        ...{ createdByMemberId: ids.member, updatedByMemberId: ids.member },
      },
    });
  }

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await cleanUp();
    ids.admin = (await prisma.member.findFirstOrThrow({ where: { role: "ADMIN" } })).id;
    const by = { createdByMemberId: ids.admin, updatedByMemberId: ids.admin };
    ids.member = (
      await prisma.member.create({
        data: {
          ...{ firstName: "Tekla", lastName: "Teszt", displayName: "Teszt Tekla" },
          ...{ email: "tekla@quick-payslip-test.example", role: "MEMBER", status: "ACTIVE" },
          ...{ currentProfile: "EMPLOYEE", timezone: "Europe/Budapest", locale: "hu-HU" },
        },
      })
    ).id;
    // June 2023 has 22 working days: 176 hours.
    await prisma.employmentSchedule.create({
      data: {
        ...{ memberId: ids.member, preset: "FULL_40", ...by },
        ...{ validFrom: new Date("2023-01-01"), validTo: new Date("2023-12-31") },
      },
    });
    const project = async (name: string) =>
      (await prisma.project.create({ data: { name, slug: `quick-payslip-test-${name}`, ...by } }))
        .id;
    ids.atlas = await project("Qpatlas");
    ids.vega = await project("Qpvega");
  });
  beforeEach(async () => {
    vi.stubEnv("QUICK_API_TOKEN", "test");
    now = new Date("2023-07-05T10:00:00Z");
    await cleanDocuments();
    quick = {
      types: [
        { id: 1, name: "Qpsalaries" },
        { id: 2, name: "Qpatlas" },
      ],
      ...{ items: [], writes: [], id: 700 },
    };
    const type = async (name: string, quickId: number) =>
      (await prisma.quickCostType.create({ data: { name, quickId } })).id;
    const salaryCostTypeId = await type("Qpsalaries", 1);
    const costTypeId = await type("Qpatlas", 2);
    await prisma.quickSettings.create({ data: { id: "system", salaryCostTypeId } });
    await prisma.quickProjectPairing.create({ data: { projectId: ids.atlas, costTypeId } });
    await prisma.quickMemberPairing.create({
      data: { memberId: ids.member, partnerId: PARTNER, partnerName: "Teszt Tekla" },
    });
    await payslip();
    await hours(ids.atlas, 11, "05");
    await hours(ids.atlas, 11, "06");
    await hours(ids.atlas, 11, "07");
    await hours(ids.atlas, 11, "08");
    for (const date of ["12", "13", "14", "15"]) await hours(ids.vega, 11, date);
  });
  afterAll(async () => {
    await cleanUp();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await prisma.$disconnect();
  });

  it("reads the gross salary for an admin to confirm, and keeps none of it", async () => {
    const { payslips } = await getQuickPayslips(MONTH, deps);
    expect(payslips).toEqual([
      expect.objectContaining({
        ...{ memberName: "Teszt Tekla", gross: { amount: "880000.00", isApproved: false } },
        ...{ inQuick: "not_found", send: null, isReplaced: false, canApprove: true },
      }),
    ]);
    expect(await prisma.quickPayslipApproval.count()).toBe(0);

    await payslip("nem szám");
    expect((await getQuickPayslips(MONTH, deps)).payslips[0]!.gross).toBeNull();
    const offline = await getQuickPayslips(MONTH, { ...deps, env: {} });
    expect(offline).toMatchObject({ quickError: "not_configured" });
    expect(offline.payslips[0]).toMatchObject({ canApprove: false, inQuick: "not_checked" });
  });

  it("shows the split without changing anything", async () => {
    const split = await look();
    expect(split).toMatchObject({ grossAmount: "880000.00", minutes: 88 * 60, month: MONTH });
    expect(split.normMinutes).toBe(176 * 60);
    expect(
      split.shares.map(({ costType, amount, isNew, isRest }) => [
        ...[costType, amount, isNew, isRest],
      ]),
    ).toEqual([
      ["Qpsalaries", "440000.00", false, true],
      ["Qpatlas", "220000.00", false, false],
      ["Qpvega", "220000.00", true, false],
    ]);
    expect(await prisma.quickProjectPairing.count({ where: { projectId: ids.vega } })).toBe(0);
    expect(await prisma.quickSend.count({ where: { memberId: ids.member } })).toBe(0);
    expect(quick.writes).toEqual([]);
  });

  it("keeps two cost types apart whose names differ only by an accent", async () => {
    quick.types.push({ id: 3, name: "Qpsálaries" });
    const { id } = await prisma.quickCostType.create({ data: { name: "Qpsálaries", quickId: 3 } });
    await saveQuickPairing({ projects: [{ projectId: ids.atlas, costType: { id } }] }, actor());
    const item = add("TT2306", [line(880_000, 1)]);
    await approve();
    expect(await tick()).toMatchObject({ sent: 1 });
    const { Qpatlas, ...others } = SPLIT;
    expect(booked(item)).toEqual({ ...others, Qpsálaries: Qpatlas });
  });

  it("uploads an approved payslip once, waits until it is read, and fills it in", async () => {
    earlier();
    await approve();
    expect(quick.writes).toEqual([]);
    expect(await tick()).toMatchObject({ retrying: 1 });
    expect(await row()).toMatchObject({ lastError: "not_read_yet", isOwnUpload: true });
    const item = quick.items[1]!;
    expect(item.filename).toBe("tekla.pdf");

    // QUiCK finds the partner, and takes the net pay for the amount.
    item.partner = PARTNER;
    item.lines = [line(585_200, 2, { vat: 27, vat_amount: "100.00" })];
    expect(await tick(1)).toMatchObject({ sent: 1 });
    expect(booked(item)).toEqual(SPLIT);
    expect(item).toMatchObject({
      ...{ invoice_number: "TT2306", partner: PARTNER, currency: HUF, tags: [8] },
      ...{ fulfilled_at: "2023-06-30T12:00:00Z", due_at: "2023-07-10T12:00:00Z" },
      payment_method: "transfer",
    });
    expect(quick.writes).toEqual([
      "POST /2/expenses/create/",
      "POST /2/expense-types/create/",
      `PATCH /2/expenses/${item.id}/update/`,
    ]);
    const [shown] = (await getQuickPayslips(MONTH, deps)).payslips;
    expect(shown).toMatchObject({
      ...{ gross: { amount: "880000.00", isApproved: true }, inQuick: "found" },
      send: { status: "SENT", lastError: null },
    });
  });

  it("fills in an upload QUiCK never reads an amount from", async () => {
    earlier();
    await approve();
    await tick();
    const item = quick.items[1]!;
    item.lines = [line(null, 2), line(null, 1)];
    expect(await tick(1)).toMatchObject({ retrying: 1 });
    expect(await tick(20)).toMatchObject({ sent: 1 });
    expect(booked(item)).toEqual(SPLIT);
  });

  it("books what was approved, even when the hours change before it is sent", async () => {
    const item = add("TT2306", [line(880_000, 1)]);
    await approve();
    await hours(ids.atlas, 8, "20");
    expect(await tick()).toMatchObject({ sent: 1 });
    expect(booked(item)).toEqual(SPLIT);
    expect(quick.items).toHaveLength(1);

    // Approved again, the new hours count.
    await approve();
    expect(await tick()).toMatchObject({ sent: 1 });
    expect(booked(item).Qpatlas![0]).toBe(260_000);
    expect(quick.items).toHaveLength(1);
  });

  it("refuses an approval of another split than the one that was looked at", async () => {
    const { fingerprint } = await look();
    const refused = (rest: object = {}) =>
      expect(
        approvePayslip({ ...input(), fingerprint, ...rest }, actor(), { ...deps, now }),
      ).rejects.toMatchObject({ code: "split_changed" });
    await refused({ grossAmount: "880001" });
    await hours(ids.atlas, 1, "21");
    await refused();
    await prisma.timeEntry.deleteMany({ where: { memberId: ids.member, durationMinutes: 60 } });
    await payslip();
    await refused();
    expect(await prisma.quickPayslipApproval.count()).toBe(0);
    expect(await prisma.quickSend.count({ where: { memberId: ids.member } })).toBe(0);
    expect(await prisma.quickProjectPairing.count({ where: { projectId: ids.vega } })).toBe(0);
  });

  it("takes the approval back when the file is replaced or deleted", async () => {
    add("TT2306", [line(880_000, 1)]);
    await approve();
    await tick();
    await payslip("900 000");
    expect(await prisma.quickPayslipApproval.count()).toBe(0);
    expect((await getQuickPayslips(MONTH, deps)).payslips[0]).toMatchObject({
      ...{ gross: { amount: "900000.00", isApproved: false }, send: null, isReplaced: true },
    });

    await approve();
    await payslip();
    const writes = quick.writes.length;
    expect(await tick()).toMatchObject({ skipped: 1 });
    expect(quick.writes).toHaveLength(writes);

    await approve();
    await deletePayslip(
      { payslipId: ids.payslip, actorMemberId: ids.admin, isAdmin: true },
      { storage },
    );
    expect(await prisma.quickPayslipApproval.count()).toBe(0);
    expect(await tick()).toMatchObject({ skipped: 1 });
  });

  it("never changes a checked item, but says when it is divided in another way", async () => {
    const item = add("TT2306", [line(880_000, 1)], { checked: true });
    await approve();
    expect(await tick()).toMatchObject({ skipped: 1 });
    expect(await row()).toMatchObject({ status: "SKIPPED", lastError: "locked_differs" });
    expect(quick.writes).toEqual([]);
    item.excluded = true;
    await approve();
    await tick();
    expect(await row()).toMatchObject({ lastError: "excluded" });
  });

  it.each([
    ["amount_differs", () => add("TT2306", [line(870_000, 1)])],
    ["several_items", () => [1, 2].map(() => add("TT2306", [line(880_000, 1)]))],
    // Uploaded by somebody by hand, and not finished.
    ["details_differ", () => add(null, [], { incomplete: true })],
    [
      "details_differ",
      () => add(null, [], { partner: null, incomplete: true, filename: "Teszt_Tekla.pdf" }),
    ],
    [
      "details_differ",
      () => add(null, [], { partner: null, incomplete: true, filename: "Berjegyzek 7.pdf" }),
    ],
    ["details_differ", () => add("TT2306", [line(880_000, 1)], { partner: 9_999 })],
  ])("leaves it to a person: %s", async (code, prepare) => {
    prepare();
    const before = structuredClone(quick.items);
    await approve();
    await tick();
    expect(await row()).toMatchObject({ status: "PENDING", lastError: code });
    expect(itemWrites()).toEqual([]);
    expect(quick.items).toEqual(before);
  });

  it("uploads next to the SZÉP card, the last month and an invoice that is not read yet", async () => {
    earlier();
    add("SZÉP2306", [line(30_000, 1)]);
    add(null, [], { partner: null, incomplete: true, filename: "invoice.pdf" });
    await approve();
    await tick();
    expect(itemWrites()).toEqual(["POST /2/expenses/create/"]);
  });

  it("says what is missing before anything is approved", async () => {
    const refused = (code: string, gross?: string) =>
      expect(look(gross)).rejects.toMatchObject({ code });
    await refused("invalid_amount", "0");
    await refused("invalid_amount", "x");
    await expect(
      getPayslipSplit({ ...input(), today: "2023-06-30" }, actor(), deps),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      look().then(() => getPayslipSplit(input(), actor(), { env: {} })),
    ).rejects.toMatchObject({
      code: "not_configured",
    });
    quick.types.push({ id: 3, name: "Qpvega - Example Ltd." });
    await refused("project_unpaired");
    quick.types.pop();
    await prisma.quickSettings.deleteMany();
    await refused("rest_unpaired");
    await prisma.quickMemberPairing.deleteMany({ where: { memberId: ids.member } });
    await refused("partner_unpaired");
    expect((await getQuickPayslips(MONTH, deps)).payslips[0]).toMatchObject({
      ...{ inQuick: "no_partner", canApprove: false },
    });
  });

  it("keeps a new cost type while an approval uses it, and logs no pay", async () => {
    await approve();
    await saveQuickPairing({ projects: [{ projectId: ids.vega, costType: null }] }, actor());
    expect(await prisma.quickCostType.count({ where: { name: "Qpvega" } })).toBe(1);
    const item = add("TT2306", [line(880_000, 1)]);
    expect(await tick()).toMatchObject({ sent: 1 });
    expect(booked(item)).toEqual(SPLIT);

    const logged = await prisma.auditLog.findMany({ where: { action: { startsWith: "quick_" } } });
    expect(logged.map(({ action }) => action)).toEqual(
      expect.arrayContaining(["quick_payslip.approved", "quick_send.sent"]),
    );
    expect(JSON.stringify(logged)).not.toMatch(/880000|440000|220000/);
  });

  async function cleanDocuments() {
    const member = { email: { endsWith: "@quick-payslip-test.example" } };
    await prisma.quickSend.deleteMany({ where: { member } });
    await prisma.payslip.deleteMany({ where: { employee: member } });
    await prisma.document.deleteMany({ where: { owner: member } });
    await prisma.timeEntry.deleteMany({ where: { member } });
    await prisma.auditLog.deleteMany({ where: { action: { startsWith: "quick_" } } });
    await prisma.quickMemberPairing.deleteMany({ where: { member } });
    await prisma.quickProjectPairing.deleteMany({
      where: { project: { slug: { startsWith: "quick-payslip-test-" } } },
    });
    await prisma.quickSettings.deleteMany();
    await prisma.quickCostType.deleteMany({ where: { name: { startsWith: "Qp" } } });
  }
  async function cleanUp() {
    await cleanDocuments();
    const member = { email: { endsWith: "@quick-payslip-test.example" } };
    await prisma.projectAssignment.deleteMany({ where: { member } });
    await prisma.employmentSchedule.deleteMany({ where: { member } });
    // Made from the leave figures of the payslip.
    await prisma.leaveAllowance.deleteMany({ where: { member } });
    await prisma.project.deleteMany({ where: { slug: { startsWith: "quick-payslip-test-" } } });
    await prisma.member.deleteMany({ where: member });
  }
});
