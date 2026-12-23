import { describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import { rankDocuments } from "./rank";
import { searchData } from "./search";
import type { SearchDb, SearchDocument, SearchProvider, SearchViewer } from "./types";
import { monthWords } from "./words";

const month = (value: string) => new Date(`${value}-01T00:00:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

/** Translates from the real English file, so a key that does not exist fails the test. */
function t(key: string) {
  const text = key
    .split(".")
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
  if (typeof text !== "string") throw new Error(`Missing message: ${key}`);
  return text;
}

const lena = { displayName: "Lena Varga", email: "lena@example.com", status: "ACTIVE" };

const rows = {
  member: [
    { id: "m-lena", firstName: "Lena", lastName: "Varga", ...lena },
    {
      id: "m-old",
      firstName: "Lenard",
      lastName: "Old",
      displayName: "Lenard Old",
      email: "old@example.com",
      status: "INACTIVE",
    },
  ],
  project: [
    {
      id: "p-atlas",
      name: "Atlas",
      slug: "atlas",
      status: "ACTIVE",
      notes: "Renewal due in spring",
      groupProjects: [{ projectGroup: { name: "Retainers" } }],
    },
    {
      id: "p-atlas-old",
      name: "Atlas",
      slug: "atlas-2024",
      status: "ARCHIVED",
      notes: null,
      groupProjects: [],
    },
  ],
  projectGroup: [
    { id: "g-1", name: "Retainers", slug: "retainers", description: "Monthly", active: true },
  ],
  projectAssignment: [
    {
      id: "a-1",
      active: true,
      notes: null,
      member: lena,
      project: { id: "p-atlas", name: "Atlas", slug: "atlas", status: "ACTIVE" },
    },
  ],
  payslip: [
    {
      id: "ps-1",
      employeeMemberId: "m-lena",
      periodStart: month("2025-03"),
      employee: lena,
      document: { originalFilename: "varga_202503.pdf" },
    },
  ],
  timesheet: [
    {
      id: "ts-1",
      contractorMemberId: "m-lena",
      periodStart: month("2025-03"),
      status: "REJECTED",
      contractor: lena,
      currentRevision: { rejectionReason: "Two days missing" },
    },
  ],
  contractorInvoice: [
    {
      id: "inv-1",
      timesheetId: "ts-1",
      invoiceNumber: "INV-2025-03",
      status: "REJECTED",
      rejectionReason: "Wrong VAT",
      document: { originalFilename: "inv.pdf" },
      timesheet: { periodStart: month("2025-03"), contractor: lena },
    },
  ],
  leave: [
    {
      id: "l-1",
      memberId: "m-lena",
      type: "SICK",
      startDate: day("2025-03-11"),
      endDate: day("2025-03-12"),
      note: "Knee surgery",
      member: lena,
    },
  ],
};

function fakeDb() {
  const calls: Record<string, { where: unknown; select: unknown }[]> = {};
  const db = Object.fromEntries(
    Object.entries(rows).map(([model, records]) => [
      model,
      {
        findMany: vi.fn(async (args: { where: unknown; select: unknown }) => {
          (calls[model] ??= []).push(args);
          return records;
        }),
      },
    ]),
  );

  return { db: db as unknown as SearchDb, calls };
}

const admin: SearchViewer = { memberId: "m-admin", isAdmin: true, profile: "EMPLOYEE" };
const employee: SearchViewer = { memberId: "m-emp", isAdmin: false, profile: "EMPLOYEE" };
const contractor: SearchViewer = { memberId: "m-con", isAdmin: false, profile: "CONTRACTOR" };

async function search(viewer: SearchViewer, query: string) {
  const { db, calls } = fakeDb();
  const groups = await searchData({ viewer, query, locale: "en", t }, { db });
  return { groups, calls, types: groups.map(({ type }) => type) };
}

describe("what a viewer may find", () => {
  it("reads an employee's own leave and payslips, and nothing else", async () => {
    const { calls, types } = await search(employee, "march");

    expect(types.sort()).toEqual(["my-leave", "my-payslip"]);
    expect(Object.keys(calls).sort()).toEqual(["leave", "payslip"]);
    expect(calls.leave).toEqual([
      expect.objectContaining({ where: { memberId: "m-emp", deletedAt: null } }),
    ]);
    expect(calls.payslip).toEqual([
      expect.objectContaining({
        where: {
          employeeMemberId: "m-emp",
          document: { status: "AVAILABLE", deletedAt: null },
        },
      }),
    ]);
  });

  it("reads a contractor's own timesheets and invoices, and nothing else", async () => {
    const { calls, types } = await search(contractor, "march");

    expect(types.sort()).toEqual(["my-invoice", "my-timesheet"]);
    expect(Object.keys(calls).sort()).toEqual(["contractorInvoice", "timesheet"]);
    expect(calls.timesheet?.[0]?.where).toEqual({ contractorMemberId: "m-con" });
    expect(calls.contractorInvoice?.[0]?.where).toEqual({
      timesheet: { contractorMemberId: "m-con" },
      status: { not: "DELETED" },
    });
  });

  it("gives an admin everyone's records beside their own", async () => {
    const { types } = await search(admin, "march");

    expect(types.sort()).toEqual([
      "invoice",
      "leave",
      "my-leave",
      "my-payslip",
      "payslip",
      "timesheet",
    ]);
  });

  it("asks the database for nothing until two characters are typed", async () => {
    const { groups, calls } = await search(admin, " m ");

    expect(groups).toEqual([]);
    expect(calls).toEqual({});
  });

  it("never selects an amount", async () => {
    const { calls } = await search(admin, "march");
    const selected = JSON.stringify(calls);

    expect(selected).not.toMatch(/amount|hourlyRate|currency/i);
  });
});

describe("what a row says", () => {
  it.each(["sick", "betegszabadság", "knee"])(
    "finds a sick leave by %s without saying what it is",
    async (query) => {
      for (const viewer of [admin, employee]) {
        const { groups } = await search(viewer, query);
        const text = JSON.stringify(groups);

        expect(groups.length).toBeGreaterThan(0);
        expect(text).not.toMatch(/sick|beteg|knee|surgery/i);
      }
    },
  );

  it("says that a hit is in a text, and only when nothing else matched", async () => {
    const note = await search(admin, "lena knee");
    expect(note.groups).toEqual([
      expect.objectContaining({
        type: "leave",
        items: [expect.objectContaining({ title: "Lena Varga", hint: "found in the note" })],
      }),
    ]);

    const reason = await search(contractor, "missing");
    expect(reason.groups[0]?.items[0]?.hint).toBe("found in the rejection reason");

    const name = await search(admin, "atlas");
    expect(name.groups[0]?.items[0]?.hint).toBeUndefined();
  });

  it("links each kind to its own record", async () => {
    const hrefs = async (viewer: SearchViewer, query: string) =>
      Object.fromEntries(
        (await search(viewer, query)).groups.map(({ type, items }) => [type, items[0]?.href]),
      );

    expect(await hrefs(admin, "lena")).toMatchObject({
      person: "/admin/people?member=m-lena",
      rate: "/admin/rates?member=m-lena",
      assignment: "/admin/projects?project=p-atlas",
      payslip: "/admin/payslips?employeeMemberId=m-lena&month=2025-03",
      timesheet: "/admin/timesheets/ts-1",
      invoice: "/admin/timesheets/ts-1",
      leave: "/admin/leave?member=m-lena&month=2025-03&hr=all",
    });
    expect(await hrefs(admin, "retainers")).toMatchObject({
      project: "/admin/projects?project=p-atlas",
      "project-group": "/admin/projects?manageGroup=g-1",
    });
    expect(await hrefs(employee, "2025")).toEqual({
      "my-leave": "/leave?month=2025-03&leave=l-1",
      "my-payslip": "/payslips?year=2025",
    });
    expect(await hrefs(contractor, "2025")).toEqual({
      "my-timesheet": "/timesheets?month=2025-03",
      "my-invoice": "/timesheets?month=2025-03",
    });
  });

  it("finds a payslip by person and month, in either language, and by its file name", async () => {
    for (const query of ["lena március", "march lena", "2025-03 varga", "varga_202503"]) {
      const { types } = await search(admin, query);
      expect(types, query).toContain("payslip");
    }
  });

  it("lists the inactive and the archived last, with a label", async () => {
    const people = (await search(admin, "len")).groups.find(({ type }) => type === "person");
    expect(people?.items.map(({ title, badge }) => [title, badge])).toEqual([
      ["Lena Varga", undefined],
      ["Lenard Old", "inactive"],
    ]);

    const projects = (await search(admin, "atlas")).groups.find(({ type }) => type === "project");
    expect(projects?.items.map(({ id, badge }) => [id, badge])).toEqual([
      ["p-atlas", undefined],
      ["p-atlas-old", "archived"],
    ]);
  });
});

describe("groups", () => {
  const provider = (documents: SearchDocument[], more?: string): SearchProvider => ({
    type: "person",
    isAvailable: () => true,
    load: async () => documents,
    moreHref: () => more ?? null,
  });
  const people = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: String(index),
      title: `Anna ${index}`,
      href: "/",
    }));

  it("shows five rows, says how many there are, and links to the rest", async () => {
    const run = (count: number) =>
      searchData(
        { viewer: admin, query: "anna", locale: "en", t },
        { db: fakeDb().db, providers: [provider(people(count), "/admin/people?q=anna")] },
      );

    const [many] = await run(7);
    expect(many).toMatchObject({ total: 7, moreHref: "/admin/people?q=anna" });
    expect(many?.items).toHaveLength(5);

    const [few] = await run(5);
    expect(few).toMatchObject({ total: 5, moreHref: null });
  });

  it("offers a filtered list only when that list would hold every match", async () => {
    const months = Array.from({ length: 6 }, (_, index) => ({
      ...rows.payslip[0]!,
      id: `ps-${index}`,
      periodStart: month(`2025-0${index + 1}`),
    }));
    const { db } = fakeDb();
    db.payslip.findMany = vi.fn(async () => months) as never;
    const groups = await searchData({ viewer: admin, query: "lena", locale: "en", t }, { db });

    expect(groups.find(({ type }) => type === "payslip")?.moreHref).toBe(
      "/admin/payslips?employeeMemberId=m-lena",
    );
  });
});

describe("rankDocuments", () => {
  const document = (id: string, extra: Partial<SearchDocument> = {}): SearchDocument => ({
    id,
    title: "March",
    href: "/",
    ...extra,
  });
  const order = (documents: SearchDocument[], query: string) =>
    rankDocuments(documents, query).map((ranked) => ranked.document.id);

  it("puts the newer month first when nothing else differs", () => {
    expect(
      order(
        [document("old", { date: "2024-03-01" }), document("new", { date: "2025-03-01" })],
        "march",
      ),
    ).toEqual(["new", "old"]);
  });

  it("puts a hit on the row before a hit in a note, and dormant rows after both", () => {
    expect(
      order(
        [
          document("dormant", { dormant: true }),
          document("note", { title: "Other", notes: [{ text: "march", hint: "note" }] }),
          document("title"),
        ],
        "march",
      ),
    ).toEqual(["title", "note", "dormant"]);
  });
});

describe("monthWords", () => {
  it("names every month a range touches, in both languages", () => {
    const words = monthWords(day("2025-12-30"), day("2026-01-02")).join(" ");

    expect(words).toContain("2025-12");
    expect(words).toContain("January 2026");
    expect(words).toContain("2025. december");
  });
});
