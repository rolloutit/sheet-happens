// @vitest-environment node
/**
 * The pairing and the preview on a real Postgres, with a QUiCK that only exists here. Runs with
 * `pnpm test:db`. June 2023 is before everything the seed writes, so the month holds only these people.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/src/server/leave/holidays", () => ({
  getHolidayCoverage: vi.fn(async () => ({ holidays: [], missingYears: [] })),
}));

import { prisma } from "@/src/server/db/client";
import { getMarginReport } from "@/src/server/margin";
import { anonymizeContracts } from "@/src/server/users/anonymize-contracts";

import { getQuickPairing, getQuickPreview, saveQuickPairing, syncQuickCostTypes } from ".";

const MONTH = "2023-06";
const day = (date: string) => new Date(`${MONTH}-${date}`);
const env = { QUICK_API_TOKEN: "test" };

let costTypes = [
  { id: 1, name: "Salaries (db test)" },
  { id: 2, name: "Atlas (db test)" },
];
const partners = [
  { id: 71, name: "Tesztelő Teri" },
  { id: 72, name: "Vállalkozó Vali e.v." },
  { id: 73, name: "Vali Works Kft. (db test)" },
  { id: 74, name: "Client Zrt. (db test)", is_customer: true, is_vendor: false },
];
let expenses: unknown[] = [];
const asked = new Set<string>();
const quick = async (input: string | URL | Request) => {
  const { pathname, searchParams } = new URL(String(input));
  asked.add(pathname);
  if (pathname.startsWith("/2/expense-types")) return Response.json({ expense_types: costTypes });
  if (pathname.startsWith("/1/partners")) return Response.json({ next: null, results: partners });
  const results = {
    ...{ currencies: [{ id: 1, name: "HUF" }], expense_types: costTypes },
    expenses: searchParams.has("is_incomplete") ? [] : expenses,
  };
  return Response.json({ next: null, results });
};
const withExtraType = async () =>
  Response.json({ expense_types: [...costTypes, { id: 9, name: "Extra (db test)" }] });
const deps = { env, fetch: quick as unknown as typeof fetch };
const expense = (partner: number, invoice_number: string, booked: [number, number][]) => ({
  // As a partner has one item of a month here, it can lend its id.
  ...{ id: partner, partner, invoice_number, currency: 1 },
  assignments: booked.map(([expense_type, net_amount]) => ({ expense_type, net_amount })),
});

describe.runIf(process.env.RUN_DB_TESTS === "1")("QUiCK pairing in Postgres", () => {
  const ids = { admin: "", employee: "", contractor: "", atlas: "", vega: "" };
  const actor = () => ({ actorMemberId: ids.admin });
  const typeId = async (name: string) =>
    (await prisma.quickCostType.findFirstOrThrow({ where: { name } })).id;

  beforeAll(async () => {
    await cleanUp();
    ids.admin = (await prisma.member.findFirstOrThrow({ where: { role: "ADMIN" } })).id;
    const createdByMemberId = ids.admin;
    const member = (
      firstName: string,
      lastName: string,
      currentProfile: "EMPLOYEE" | "CONTRACTOR",
    ) =>
      prisma.member.create({
        data: {
          ...{ firstName, lastName, displayName: `${firstName} ${lastName}`, currentProfile },
          ...{ email: `${firstName.toLowerCase()}@quick-db-test.example`, role: "MEMBER" },
          ...{ status: "ACTIVE", timezone: "Europe/Budapest", locale: "hu-HU" },
        },
      });
    const project = (name: string) =>
      prisma.project.create({
        data: {
          ...{ name, slug: `quick-db-test-${name.slice(0, 4).toLowerCase().trim()}` },
          ...{ createdByMemberId, updatedByMemberId: ids.admin },
        },
      });
    ids.employee = (await member("Teri", "Tesztelő", "EMPLOYEE")).id;
    ids.contractor = (await member("Vali", "Vállalkozó", "CONTRACTOR")).id;
    ids.atlas = (await project("ATLAS (db test)")).id;
    ids.vega = (await project("Vega (db test)")).id;

    await prisma.baseSalaryPeriod.create({
      data: {
        ...{ memberId: ids.employee, validFrom: new Date("2023-01-01"), monthlyAmount: "880000" },
        ...{ currencyCode: "HUF", createdByMemberId },
      },
    });
    await prisma.employmentSchedule.create({
      data: {
        ...{ memberId: ids.employee, preset: "FULL_40", validFrom: new Date("2023-01-01") },
        // Nobody in the seed is employed this early, and nobody else may see this one later.
        ...{ validTo: new Date("2023-12-31"), createdByMemberId, updatedByMemberId: ids.admin },
      },
    });

    // June 2023 has 22 working days: 176 hours.
    const entry = async (memberId: string, projectId: string, date: string, hours: number) => {
      const key = { memberId, projectId };
      const assignment =
        (await prisma.projectAssignment.findFirst({ where: key })) ??
        (await prisma.projectAssignment.create({
          data: { ...key, validFrom: day("01"), createdByMemberId },
        }));
      return prisma.timeEntry.create({
        data: {
          ...{ ...key, projectAssignmentId: assignment.id, localDate: day(date) },
          ...{
            durationMinutes: hours * 60,
            description: "Db test",
            source: "FORM",
            timezone: "Europe/Budapest",
          },
          ...{ createdByMemberId: memberId, updatedByMemberId: memberId },
        },
      });
    };
    await entry(ids.employee, ids.atlas, "05", 11);
    await entry(ids.employee, ids.vega, "06", 11);
    const worked = [
      await entry(ids.contractor, ids.atlas, "05", 2),
      await entry(ids.contractor, ids.vega, "06", 1),
    ];

    const timesheet = await prisma.timesheet.create({
      data: {
        ...{ contractorMemberId: ids.contractor, periodStart: day("01"), periodEnd: day("30") },
        ...{ currencyCode: "HUF", status: "SUBMITTED" },
      },
    });
    const revision = await prisma.timesheetRevision.create({
      data: {
        ...{ timesheetId: timesheet.id, revisionNumber: 1, status: "SUBMITTED" },
        ...{ submittedAt: new Date(), currencyCode: "HUF", totalMinutes: 180 },
        ...{ totalAmount: "30000", createdByMemberId: ids.contractor },
        snapshotLines: {
          create: worked.map((line) => ({
            ...{ sourceTimeEntryId: line.id, memberId: line.memberId, projectId: line.projectId },
            ...{ projectAssignmentId: line.projectAssignmentId, localDate: line.localDate },
            ...{ description: "Db test", durationMinutes: line.durationMinutes },
            ...{ rateSource: "MEMBER_DEFAULT", hourlyRate: "10000", currencyCode: "HUF" },
            lineAmount: (line.durationMinutes / 60) * 10_000,
          })),
        },
      },
    });
    await prisma.timesheet.update({
      where: { id: timesheet.id },
      data: { currentRevisionId: revision.id },
    });
  });

  afterAll(async () => {
    await cleanUp();
    await prisma.$disconnect();
  });

  it("shows the split without a token, a pairing or a payslip", async () => {
    const preview = await getQuickPreview(MONTH, { env: {} });
    expect(preview).toMatchObject({ quickError: "not_configured", salaryCostTypeMissing: true });
    expect(preview.unpairedProjects).toEqual(["ATLAS (db test)", "Vega (db test)"]);
    const [employee, contractor] = preview.people;
    expect(employee).toMatchObject({
      ...{ memberId: ids.employee, amount: "880000.00", amountSource: "base_salary" },
      ...{ minutes: 22 * 60, normMinutes: 176 * 60, comparison: "not_checked" },
    });
    expect(employee!.lines.map(({ calculated }) => calculated)).toEqual([
      ...["770000.00", "55000.00", "55000.00"],
    ]);
    expect(contractor).toMatchObject({ memberId: ids.contractor, amount: "30000.00" });
    expect(preview.people).toHaveLength(2);
  });

  /** The pay of the employee by project name; the rest is under the name of its cost type. */
  const marginPay = async () => {
    const filters = { from: MONTH, to: MONTH, memberIds: [ids.employee] };
    const { projects, rest } = await getMarginReport(filters, "2024-05-15");
    return Object.fromEntries([
      ...projects.map(({ projectName, pay }) => [projectName, pay]),
      ...rest.map(({ costTypeName, pay }) => [costTypeName, pay]),
    ]);
  };

  it("divides a salary like the margin report", async () => {
    const [employee] = (await getQuickPreview(MONTH, { env: {} })).people;
    const [rest, atlas, vega] = employee!.lines.map(({ calculated }) => calculated);
    expect(await marginPay()).toEqual({
      ...{ "ATLAS (db test)": atlas, "Vega (db test)": vega, null: rest },
    });
  });

  it("fetches the cost types, and suggests what has the same name", async () => {
    await syncQuickCostTypes(actor(), deps);
    const pairing = await getQuickPairing("2024-05-15", deps);
    const atlas = pairing.projects.find(({ projectId }) => projectId === ids.atlas);
    expect(atlas).toMatchObject({
      ...{ costTypeId: null, suggestedCostTypeId: await typeId("Atlas (db test)") },
    });
    const members = new Map(pairing.members.map((row) => [row.memberId, row]));
    const byName = (partner: unknown) => ({ partner, invoiceNumber: null });
    expect(members.get(ids.employee)?.suggestion).toEqual(byName(partners[0]));
    expect(members.get(ids.contractor)?.suggestion).toEqual(byName(partners[1]));
    // Without the one that is only a client.
    expect(pairing.partners?.map(({ id }) => id).sort()).toEqual([71, 72, 73]);
  });

  const rowOf = async (memberId: string, today = "2024-05-15") =>
    (await getQuickPairing(today, deps)).members.find((row) => row.memberId === memberId);

  it("suggests the company an accepted invoice is under", async () => {
    const { id: timesheetId, currentRevisionId } = await prisma.timesheet.findFirstOrThrow({
      where: { contractorMemberId: ids.contractor },
    });
    const uploadedByMemberId = ids.contractor;
    const file = await prisma.document.create({
      data: {
        ...{ type: "CONTRACTOR_INVOICE", ownerMemberId: ids.contractor, uploadedByMemberId },
        ...{ storageKey: "quick-db-test/a", originalFilename: "a.pdf", storageBucket: "test" },
        ...{ contentType: "application/pdf", byteSize: 1 },
      },
    });
    const { id } = await prisma.contractorInvoice.create({
      data: {
        ...{ timesheetId, timesheetRevisionId: currentRevisionId!, documentId: file.id },
        ...{ invoiceNumber: "2023/1", declaredAmount: "30000", currencyCode: "HUF" },
        ...{ status: "ACCEPTED", role: "ORIGINAL", uploadedByMemberId },
      },
    });
    const suggestion = async () => (await rowOf(ids.contractor, "2023-08-15"))?.suggestion;
    // Somebody else's with the same number.
    expenses = [expense(71, "2023/1", [[2, 45_000]])];
    expect(await suggestion()).toMatchObject({ partner: { id: 72 }, invoiceNumber: null });
    expenses.push(expense(73, "2023/1", [[2, 30_000]]));
    expect(await suggestion()).toEqual({
      ...{ partner: { id: 73, name: partners[2]!.name }, invoiceNumber: "2023/1" },
    });
    // Two that fit do not say which one it is, so the name counts again.
    expenses.push(expense(72, "2023/1", [[2, 30_000]]));
    expect(await suggestion()).toMatchObject({ partner: { id: 72 }, invoiceNumber: null });
    // The company on the invoice is somebody else's already, and the name must not say another one.
    expenses = [expense(73, "2023/1", [[2, 30_000]])];
    const pair = (partnerId: number | null) =>
      saveQuickPairing({ members: [{ memberId: ids.employee, partnerId }] }, actor(), deps);
    await pair(73);
    expect(await suggestion()).toBeNull();
    await prisma.quickMemberPairing.delete({ where: { memberId: ids.employee } });
    await prisma.auditLog.deleteMany({ where: { action: "quick_pairing.member_changed" } });
    expenses = [];
    await prisma.contractorInvoice.delete({ where: { id } });
    await prisma.document.delete({ where: { id: file.id } });
  });

  it("does not suggest a partner again that was declined, and none that is taken", async () => {
    const save = (change: { partnerId: number | null; suggestedOver?: number | null }) =>
      saveQuickPairing({ members: [{ memberId: ids.contractor, ...change }] }, actor(), deps);
    await save({ partnerId: null });
    expect(await rowOf(ids.contractor)).toMatchObject({ partner: null, suggestion: null });

    // Nor does a page that was opened before that bring it back.
    await save({ partnerId: 72, suggestedOver: null });
    expect((await rowOf(ids.contractor))?.partner).toBeNull();

    // It is declined for somebody with a rest cost type of their own as well.
    const restCostTypeId = (await prisma.quickCostType.findFirstOrThrow()).id;
    await prisma.quickMemberPairing.update({
      where: { memberId: ids.contractor },
      data: { restCostTypeId },
    });
    expect((await rowOf(ids.contractor))?.suggestion).toBeNull();

    // A suggestion shown before somebody else chose one does not take its place.
    await save({ partnerId: 71 });
    await save({ partnerId: 72, suggestedOver: null });
    expect((await rowOf(ids.contractor))?.partner?.id).toBe(71);
    expect((await rowOf(ids.employee))?.suggestion).toBeNull();
    const late = { memberId: ids.employee, partnerId: 71, suggestedOver: null };
    await saveQuickPairing({ members: [late] }, actor(), deps);
    expect((await rowOf(ids.employee))?.partner).toBeNull();
    await expect(save({ partnerId: 74 })).rejects.toThrow("unknown_partner");

    // One that was chosen before clients were left out.
    await prisma.quickMemberPairing.update({
      where: { memberId: ids.contractor },
      data: { partnerId: 74, partnerName: partners[3]!.name },
    });
    expect(await rowOf(ids.contractor)).toMatchObject({
      ...{ isPartnerClient: true, suggestion: { partner: { id: 72 } } },
    });
    await prisma.quickMemberPairing.delete({ where: { memberId: ids.contractor } });
  });

  it("notes in the audit log only a fetch that changed the list", async () => {
    const fetches = () => prisma.auditLog.count({ where: { action: "quick_cost_types.fetched" } });
    const before = await fetches();
    const now = new Date("2024-05-15T10:00:00Z");
    await syncQuickCostTypes(actor(), { ...deps, now });
    expect(await fetches()).toBe(before);
    const { costTypesSyncedAt } = await getQuickPairing("2024-05-15", deps);
    expect(costTypesSyncedAt).toBe(now.toISOString());

    const extra = { ...deps, fetch: withExtraType as unknown as typeof fetch };
    await syncQuickCostTypes(actor(), extra);
    expect(await fetches()).toBe(before + 1);
    // And one that is gone again.
    await syncQuickCostTypes(actor(), deps);
    expect(await fetches()).toBe(before + 2);
  });

  it("does not mark a type that the queue created while the list was read", async () => {
    const name = "Created meanwhile (db test)";
    const fetch = async () => {
      await prisma.quickCostType.create({ data: { name, quickId: 10 } });
      return Response.json({ expense_types: costTypes });
    };
    await syncQuickCostTypes(actor(), { ...deps, fetch: fetch as unknown as typeof deps.fetch });
    const created = () => prisma.quickCostType.findFirstOrThrow({ where: { name } });
    expect((await created()).missingSince).toBeNull();
    // The next list does say whether it is there.
    await syncQuickCostTypes(actor(), deps);
    expect((await created()).missingSince).not.toBeNull();
  });

  it("saves a pairing, with one new type for two who want the same", async () => {
    const atlas = { id: await typeId("Atlas (db test)") };
    await saveQuickPairing(
      {
        projects: [
          { projectId: ids.atlas, costType: atlas },
          { projectId: ids.vega, costType: { name: " Vega   (DB test)" } },
        ],
        members: [
          { memberId: ids.employee, partnerId: 71 },
          { memberId: ids.contractor, partnerId: 72, restCostType: { name: "VEGA (db test)" } },
        ],
        settings: { salaryCostType: { name: "salaries (db test)" } },
      },
      actor(),
      deps,
    );
    const pending = await prisma.quickCostType.findMany({
      where: { quickId: null },
      include: { projects: true, restOfMembers: true },
    });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ name: "Vega (DB test)", pendingKey: "vega (db test)" });
    expect(pending[0]!.projects).toHaveLength(1);
    expect(pending[0]!.restOfMembers).toHaveLength(1);
    const pairing = await getQuickPairing("2024-05-15", deps);
    // The same name is the type QUiCK already has.
    expect(pairing.salaryCostTypeId).toBe(await typeId("Salaries (db test)"));
    const saved = pairing.members.find(({ memberId }) => memberId === ids.contractor);
    expect(saved?.partner).toEqual(partners[1]);
  });

  it("tells the margin report where the rest of a salary goes", async () => {
    expect(await marginPay()).toMatchObject({ "Salaries (db test)": "770000.00" });
    const restCostType = { id: await typeId("Atlas (db test)") };
    const setRest = (type: typeof restCostType | null) =>
      saveQuickPairing(
        { members: [{ memberId: ids.employee, partnerId: 71, restCostType: type }] },
        actor(),
        deps,
      );
    // The type stands for one project only, so the rest counts there.
    await setRest(restCostType);
    expect(await marginPay()).toEqual({
      ...{ "ATLAS (db test)": "825000.00", "Vega (db test)": "55000.00" },
    });
    await setRest(null);
    expect(await marginPay()).toHaveProperty("Salaries (db test)");
  });

  it("compares with what is booked, and takes the gross salary from there", async () => {
    // Booked by hand with a bonus, and one of the two projects was forgotten.
    expenses = [
      expense(71, "TT2306", [
        [1, 866_250],
        [2, 61_875],
      ]),
      expense(72, "V-2023-1", [[2, 30_000]]),
    ];
    let preview = await getQuickPreview(MONTH, deps);
    let [employee, contractor] = preview.people;
    expect(employee).toMatchObject({ amount: "928125.00", amountSource: "payslip" });
    expect(employee!.comparison).toBe("differs");
    expect(contractor!.comparison).toBe("no_invoice");

    // The new type turned up in QUiCK in the meantime, and the split was booked by the rule.
    costTypes = [...costTypes, { id: 3, name: "Vega (db test)" }];
    await syncQuickCostTypes(actor(), deps);
    expect(await prisma.quickCostType.count({ where: { quickId: null } })).toBe(0);
    expenses = [
      expense(71, "TT2306", [
        [1, 866_250],
        [2, 61_875],
        [3, 61_875],
      ]),
    ];
    preview = await getQuickPreview(MONTH, deps);
    [employee, contractor] = preview.people;
    expect(employee).toMatchObject({ amount: "990000.00", comparison: "matches" });
    expect(preview).toMatchObject({ quickError: null, unpairedProjects: [] });
  });

  it("only marks a type that is gone from QUiCK", async () => {
    costTypes = costTypes.filter(({ id }) => id !== 2);
    await syncQuickCostTypes(actor(), deps);
    const { costTypes: options } = await getQuickPairing("2024-05-15", deps);
    expect(options.find(({ name }) => name === "Atlas (db test)")?.state).toBe("missing");
    expect(await prisma.quickProjectPairing.count({ where: { projectId: ids.atlas } })).toBe(1);
  });

  it("refuses a partner or a type that does not exist, and saves nothing then", async () => {
    const vega = { projectId: ids.vega, costType: null };
    const members = [{ memberId: ids.employee, partnerId: 999 }];
    await expect(saveQuickPairing({ projects: [vega], members }, actor(), deps)).rejects.toThrow(
      "unknown_partner",
    );
    const unknown = { id: "11111111-1111-4111-8111-111111111111" };
    await expect(
      saveQuickPairing(
        { projects: [vega, { projectId: ids.atlas, costType: unknown }] },
        actor(),
        deps,
      ),
    ).rejects.toThrow("unknown_cost_type");
    expect(await prisma.quickProjectPairing.count({ where: { projectId: ids.vega } })).toBe(1);
  });

  it("removes a new type with the last thing it was for", async () => {
    const pair = (name: string | null) =>
      saveQuickPairing(
        { projects: [{ projectId: ids.vega, costType: name === null ? null : { name } }] },
        actor(),
        deps,
      );
    await pair("Short lived (db test)");
    expect(await prisma.quickCostType.count({ where: { quickId: null } })).toBe(1);
    await pair(null);
    expect(await prisma.quickCostType.count({ where: { quickId: null } })).toBe(0);
  });

  it("logs who was paired without a name, and forgets the pairing with the person", async () => {
    const logged = await prisma.auditLog.findMany({
      where: { action: "quick_pairing.member_changed", targetId: ids.employee },
      orderBy: { createdAt: "asc" },
    });
    expect(logged).toHaveLength(3);
    expect(logged[0]!.after).toEqual({ partnerId: 71, restCostType: null });
    await prisma.$transaction((tx) => anonymizeContracts(tx, ids.employee));
    expect(await prisma.quickMemberPairing.count({ where: { memberId: ids.employee } })).toBe(0);
  });

  it("asked QUiCK for nothing but lists", () => {
    expect([...asked].sort()).toEqual(["/1/partners/", "/2/expense-types/", "/2/expenses/"]);
  });
});

async function cleanUp() {
  const members = { email: { endsWith: "@quick-db-test.example" } };
  await prisma.timesheet.deleteMany({ where: { contractor: members } });
  await prisma.document.deleteMany({ where: { owner: members } });
  await prisma.timeEntry.deleteMany({ where: { member: members } });
  await prisma.auditLog.deleteMany({ where: { action: { startsWith: "quick_" } } });
  await prisma.projectAssignment.deleteMany({ where: { member: members } });
  await prisma.employmentSchedule.deleteMany({ where: { member: members } });
  await prisma.baseSalaryPeriod.deleteMany({ where: { member: members } });
  await prisma.member.deleteMany({ where: members });
  await prisma.project.deleteMany({ where: { name: { endsWith: "(db test)" } } });
  await prisma.quickSettings.deleteMany();
  await prisma.quickCostType.deleteMany({
    where: { name: { endsWith: "(db test)", mode: "insensitive" } },
  });
}
