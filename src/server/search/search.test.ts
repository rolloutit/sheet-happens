import { describe, expect, it, vi } from "vitest";

import { Prisma } from "@/src/server/db/generated/client";
import en from "@/messages/en.json";
import { lookInside } from "./inside";
import { rankDocuments } from "./rank";
import { findRecords } from "./records";
import { searchData } from "./search";
import type {
  OpenableRecord,
  SearchDb,
  SearchDocument,
  SearchProvider,
  SearchRecord,
  SearchViewer,
} from "./types";
import { monthWords } from "./words";

const month = (value: string) => new Date(`${value}-01T00:00:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

/** Translates from the real English file, so a key that does not exist fails the test. */
function t(key: string, values: Record<string, string | number> = {}) {
  const text = key
    .split(".")
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
  if (typeof text !== "string") throw new Error(`Missing message: ${key}`);
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
}

const lena = { displayName: "Lena Varga", email: "lena@example.com", status: "ACTIVE" };

const rows = {
  member: [
    {
      id: "m-lena",
      firstName: "Lena",
      lastName: "Varga",
      ...lena,
      deletedAt: null,
      timeReopenings: [{ reason: "Forgot the offsite" }],
      profilePeriods: [{ reason: "Moved to a contract" }],
      defaultRatePeriods: [{ note: "Yearly raise" }],
      projectAssignments: [{ overrideRates: [{ note: "Premium support" }] }],
    },
    {
      id: "m-old",
      firstName: "Lenard",
      lastName: "Old",
      displayName: "Lenard Old",
      email: "old@example.com",
      status: "INACTIVE",
      deletedAt: null as Date | null,
      timeReopenings: [],
      profilePeriods: [],
      defaultRatePeriods: [],
      projectAssignments: [],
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
      documentId: "doc-payslip",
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
      events: [{ reason: "Two days missing" }, { reason: "Client asked for a split" }],
    },
  ],
  contractorInvoice: [
    {
      id: "inv-1",
      timesheetId: "ts-1",
      documentId: "doc-invoice",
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
      attachmentDocumentId: "doc-sick-note",
      member: lena,
    },
  ],
  leaveAllowance: [
    { id: "al-1", memberId: "m-lena", year: 2025, note: "Two carried over", member: lena },
  ],
  monthlyHourDeclaration: [
    {
      id: "d-1",
      memberId: "m-lena",
      periodStart: month("2025-03"),
      note: "Hours per the client's portal",
      proofDocumentId: "doc-proof",
      adminModificationReason: "Typo fixed",
      member: lena,
      project: { name: "Vega", slug: "vega" },
    },
  ],
  reportExport: [
    {
      id: "re-1",
      title: "Atlas quarterly",
      view: "PROJECT",
      filters: {
        period: "custom",
        anchor: "2025-01-01",
        periodStart: "2025-01-01",
        periodEnd: "2025-03-31",
        projectIds: ["p-atlas"],
        projectGroupIds: [],
        memberIds: [],
        billing: "all",
      },
      createdAt: day("2025-04-02"),
    },
    {
      id: "re-2",
      title: "Atlas unreadable",
      view: "USER",
      filters: {},
      createdAt: day("2025-04-02"),
    },
  ],
  attendanceExport: [
    {
      id: "ae-1",
      year: 2025,
      months: [2, 3],
      subject: "Working time record",
      recipients: ["office@accountant.example"],
      cc: [],
      createdAt: day("2025-04-02"),
    },
  ],
};

/** What the database answers for a time entry search; its SQL is tested by `pnpm test:db`. */
const entryRow = {
  member_id: "m-lena",
  project_id: "p-atlas",
  description: "Code review",
  count: 12,
  last_date: day("2025-03-18"),
  score: 0.8,
  in_reason: false,
  total: 1,
};

/** The files each kind's search may look into, and the one that holds the word "parking". */
const files = {
  payslip: "doc-payslip",
  contractor_invoice: "doc-invoice",
  hours_proof: "doc-proof",
  sick_note: "doc-sick-note",
};

function fakeDb(entryRows: (typeof entryRow)[] = []) {
  const calls: Record<string, { where: unknown; select?: unknown }[]> = {};
  const entryQueries: Prisma.Sql[] = [];
  const fileQueries: Prisma.Sql[] = [];
  const db: Record<string, unknown> = Object.fromEntries(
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

  db.timeEntry = {
    aggregate: async (args: { where: unknown }) => {
      (calls.timeEntry ??= []).push(args);
      return { _min: { localDate: day("2025-03-03") }, _max: { localDate: day("2025-03-18") } };
    },
  };
  db.$queryRaw = async (text: TemplateStringsArray, ...values: unknown[]) => {
    const query = Prisma.sql(text, ...values);
    if (query.sql.includes("document_texts")) {
      fileQueries.push(query);
      const type = Object.keys(files).find((key) => query.values.includes(key));
      return query.values.includes("parking")
        ? [{ document_id: files[type as keyof typeof files], known: ["parking"] }]
        : [];
    }
    entryQueries.push(query);
    return entryRows;
  };

  return { db: db as unknown as SearchDb, calls, entryQueries, fileQueries };
}

const admin: SearchViewer = { memberId: "m-admin", isAdmin: true, profile: "EMPLOYEE" };
const employee: SearchViewer = { memberId: "m-emp", isAdmin: false, profile: "EMPLOYEE" };
const contractor: SearchViewer = { memberId: "m-con", isAdmin: false, profile: "CONTRACTOR" };

async function search(viewer: SearchViewer, query: string, entryRows?: (typeof entryRow)[]) {
  const { db, calls, entryQueries, fileQueries } = fakeDb(entryRows);
  const groups = await searchData({ viewer, query, locale: "en", t }, { db });
  return { groups, calls, entryQueries, fileQueries, types: groups.map(({ type }) => type) };
}

describe("what a viewer may find", () => {
  /** What every member's own hours are read with, and nothing wider. */
  function expectOwnHours(
    { calls, entryQueries }: Awaited<ReturnType<typeof search>>,
    memberId: string,
  ) {
    const own = { memberId, deletedAt: null, source: { not: "DECLARED" } };
    expect(calls.monthlyHourDeclaration?.map(({ where }) => where)).toEqual([{ memberId }]);
    expect(calls.timeEntry?.map(({ where }) => where)).toEqual([own]);
    expect(calls.project?.map(({ where }) => where)).toEqual([{ timeEntries: { some: own } }]);
    expect(entryQueries).toHaveLength(1);
    expect(entryQueries[0]!.sql).toMatch(/deleted_at IS NULL .* AND member_id = \?::uuid/);
    expect(entryQueries[0]!.values).toContain(memberId);
    // An admin's reason for a correction is no way to find an entry for anybody else.
    expect(entryQueries[0]!.sql).not.toContain("fold_text(admin_modification_reason)");
  }

  /** Which kinds of file were searched, every one of them bound to this owner. */
  function expectOwnFiles(
    { fileQueries }: Awaited<ReturnType<typeof search>>,
    memberId: string,
    types: (keyof typeof files)[],
  ) {
    expect(fileQueries).toHaveLength(types.length);
    for (const { sql, values } of fileQueries) {
      expect(sql).toMatch(/AND document\.owner_member_id = \?::uuid/);
      expect(values).toContain(memberId);
      expect(types.filter((type) => values.includes(type))).toHaveLength(1);
    }
  }

  it("reads an employee's own leave, payslips and hours, and nothing else", async () => {
    const result = await search(employee, "march");
    const { calls, types } = result;

    expect(types.sort()).toEqual(["my-declared-hours", "my-leave", "my-payslip"]);
    expect(Object.keys(calls).sort()).toEqual([
      "leave",
      "monthlyHourDeclaration",
      "payslip",
      "project",
      "timeEntry",
    ]);
    expectOwnHours(result, "m-emp");
    expectOwnFiles(result, "m-emp", ["payslip", "sick_note", "hours_proof"]);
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

  it("reads a contractor's own timesheets, invoices and hours, and nothing else", async () => {
    const result = await search(contractor, "march");
    const { calls, types } = result;

    expect(types.sort()).toEqual(["my-declared-hours", "my-invoice", "my-timesheet"]);
    expect(Object.keys(calls).sort()).toEqual([
      "contractorInvoice",
      "monthlyHourDeclaration",
      "project",
      "timeEntry",
      "timesheet",
    ]);
    expectOwnHours(result, "m-con");
    expectOwnFiles(result, "m-con", ["contractor_invoice", "hours_proof"]);
    expect(calls.timesheet?.[0]?.where).toEqual({ contractorMemberId: "m-con" });
    expect(calls.contractorInvoice?.[0]?.where).toEqual({
      timesheet: { contractorMemberId: "m-con" },
      status: { not: "DELETED" },
    });
  });

  it("gives an admin everyone's records beside their own", async () => {
    const { types, entryQueries } = await search(admin, "march", [entryRow]);

    expect(types.sort()).toEqual([
      "attendance-export",
      "declared-hours",
      "invoice",
      "leave",
      "my-declared-hours",
      "my-leave",
      "my-payslip",
      "my-time-entry",
      "payslip",
      "report-export",
      "time-entry",
      "timesheet",
    ]);
    const everyone = entryQueries.find(({ sql }) => sql.includes("member_id = ANY"));
    expect(everyone?.sql).toContain("fold_text(admin_modification_reason)");
    expect(everyone?.values).toContainEqual(["m-lena", "m-old"]);
  });

  it("searches everyone's files for an admin, and binds the search in their own records", async () => {
    const { fileQueries } = await search(admin, "parking");
    const bound = fileQueries.filter(({ sql }) => sql.includes("owner_member_id = ?"));

    expect(fileQueries).toHaveLength(7);
    expect(bound).toHaveLength(3);
    for (const { values } of bound) expect(values).toContain("m-admin");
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
  it("says that the match is in the file, and never what is in there", async () => {
    const everyone = ["declared-hours", "invoice", "leave", "payslip"];
    for (const [viewer, expected] of [
      [admin, [...everyone, "my-declared-hours", "my-leave", "my-payslip"]],
      [employee, ["my-declared-hours", "my-leave", "my-payslip"]],
      [contractor, ["my-declared-hours", "my-invoice"]],
    ] as const) {
      const { groups, types } = await search(viewer, "march parking");

      expect(types.sort()).toEqual([...expected].sort());
      for (const { items } of groups) expect(items[0]?.hint).toBe("found in the file");
      expect(JSON.stringify(groups)).not.toMatch(/parking|sick/i);
    }
  });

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

  it.each([
    ["offsite", "person", "found in the reopening reason"],
    ["contract moved", "person", "found in the profile change reason"],
    ["raise", "rate", "found in the note"],
    ["premium", "rate", "found in the note"],
    ["split", "timesheet", "found in a reason in its history"],
    ["carried", "allowance", "found in the note"],
    ["portal", "declared-hours", "found in the note"],
    ["typo", "declared-hours", "found in the correction reason"],
  ])("lets an admin, and nobody else, find %s in a %s", async (query, type, hint) => {
    const { groups } = await search(admin, query);
    const group = groups.find((candidate) => candidate.type === type);
    expect(group?.items[0]).toMatchObject({ title: "Lena Varga", hint });
    expect(JSON.stringify(group).toLowerCase()).not.toContain(query);

    for (const viewer of [employee, contractor]) {
      expect((await search(viewer, query)).types).not.toContain(type);
    }
  });

  it("does not let a member find their hours by an admin's reason", async () => {
    expect((await search(contractor, "typo")).groups).toEqual([]);
    expect((await search(contractor, "portal")).types).toEqual(["my-declared-hours"]);
  });

  it("shows a repeated entry once, with how often and when last", async () => {
    const mine = await search(contractor, "review", [entryRow]);
    expect(mine.groups).toEqual([
      {
        type: "my-time-entry",
        total: 1,
        moreHref: null,
        items: [
          expect.objectContaining({
            title: "Code review",
            subtitle: "Atlas · 12× · last on Mar 18, 2025",
            href: "/time?view=days&day=2025-03-18",
            hint: undefined,
          }),
        ],
      },
    ]);

    const row = { ...entryRow, count: 1, description: "", in_reason: true };
    const { groups } = await search(admin, "review", [row]);
    expect(groups.find(({ type }) => type === "time-entry")?.items[0]).toMatchObject({
      title: "No description",
      subtitle: "Lena Varga · Atlas · Mar 18, 2025",
      href: "/admin/reports?period=day&anchor=2025-03-18&member=m-lena",
      hint: "found in the correction reason",
    });
  });

  it("links each kind to its own record", async () => {
    const hrefs = async (viewer: SearchViewer, query: string) =>
      Object.fromEntries(
        (await search(viewer, query)).groups.map(({ type, items }) => [type, items[0]?.href]),
      );

    expect(await hrefs(admin, "lena")).toMatchObject({
      person: "/admin/people/m-lena",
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
    expect(await hrefs(admin, "2025")).toMatchObject({
      allowance: "/admin/leave?member=m-lena&year=2025&hr=all",
      "declared-hours": "/admin/declared-hours?month=2025-03-01",
      "attendance-export": "/admin/attendance?year=2025&months=2%2C3",
      "report-export":
        "/admin/reports?period=custom&view=PROJECT&anchor=2025-01-01&start=2025-01-01" +
        "&end=2025-03-31&billing=all&project=p-atlas",
    });
    expect(await hrefs(admin, "office accountant")).toHaveProperty("attendance-export");
    expect(await hrefs(employee, "2025")).toEqual({
      "my-declared-hours": "/time?view=weeks&day=2025-03-01",
      "my-leave": "/leave?month=2025-03&leave=l-1",
      "my-payslip": "/payslips?year=2025",
    });
    expect(await hrefs(contractor, "2025")).toEqual({
      "my-declared-hours": "/time?view=weeks&day=2025-03-01",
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

  it("finds an archived person, last and labelled, and offers no list that leaves them out", async () => {
    const { db, calls } = fakeDb();
    const [lena, inactive] = rows.member;
    const gone = { ...inactive!, status: "DELETED", deletedAt: day("2026-06-01") };
    const members = [
      { ...gone, id: "m-gone", displayName: "Lena Gone" },
      ...Array.from({ length: 5 }, (_, index) => ({ ...lena!, id: `m-${index}` })),
    ];
    const findMany = db.member.findMany;
    db.member.findMany = vi.fn(async (args: never) => {
      await findMany(args);
      return members;
    }) as never;

    const few = await searchData({ viewer: admin, query: "lena gone", locale: "en", t }, { db });
    expect(few.find(({ type }) => type === "person")?.items).toEqual([
      expect.objectContaining({ badge: "archived", href: "/admin/people/m-gone" }),
    ]);
    // Anonymized people stay out, whatever they left behind.
    expect(calls.member?.map(({ where }) => where)).toContainEqual({ anonymizedAt: null });

    const many = await searchData({ viewer: admin, query: "lena", locale: "en", t }, { db });
    const people = many.find(({ type }) => type === "person");
    expect(people).toMatchObject({ total: 6, moreHref: null });
    expect(people?.items.map(({ id }) => id)).not.toContain("m-gone");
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

describe("the manual", () => {
  const topics = async (viewer: SearchViewer, query: string) =>
    (await search(viewer, query)).groups.find(({ type }) => type === "manual-topic");

  it("finds a chapter by its title or summary, in either language, and links to it", async () => {
    for (const query of ["time tracking manual", "napi és heti időrögzítés"]) {
      expect((await topics(employee, query))?.items).toEqual([
        expect.objectContaining({
          title: "Time tracking",
          href: "/help?tab=manual#time-tracking",
        }),
      ]);
    }
  });

  it("leaves out the chapters written for somebody else", async () => {
    expect((await topics(contractor, "contractor invoices"))?.total).toBe(1);
    expect(await topics(employee, "contractor invoices")).toBeUndefined();
    expect(await topics(contractor, "people and access")).toBeUndefined();
    expect(await topics(admin, "people and access")).toMatchObject({ total: 1 });
  });

  it("comes below the data, however well it matches", async () => {
    const { types } = await search(admin, "rates");
    expect(types).toContain("rate");
    expect(types.at(-1)).toBe("manual-topic");
  });
});

describe("findRecords", () => {
  const find = async (viewer: SearchViewer, records: SearchRecord[]) => {
    const { db, calls } = fakeDb();
    const found = await findRecords({ viewer, locale: "en", t, records }, db);
    return { calls, found: found.map(({ type, id }) => `${type}:${id}`), rows: found };
  };

  it("gives the rows in the order asked, without the ones that are gone", async () => {
    const { rows, found } = await find(admin, [
      { type: "payslip", id: "ps-1" },
      { type: "person", id: "m-deleted" },
      { type: "person", id: "m-lena" },
    ]);

    expect(found).toEqual(["payslip:ps-1", "person:m-lena"]);
    expect(rows[1]).toEqual({
      type: "person",
      id: "m-lena",
      title: "Lena Varga",
      subtitle: "lena@example.com",
      badge: undefined,
      hint: undefined,
      href: "/admin/people/m-lena",
    });
  });

  it("gives five at most", async () => {
    const many = await find(
      admin,
      Array.from({ length: 6 }, () => ({ type: "person" as const, id: "m-lena" })),
    );
    expect(many.found).toHaveLength(5);
  });

  it("asks nothing of the database for a type that is not the viewer's", async () => {
    const everybodys: SearchRecord[] = [
      { type: "person", id: "m-lena" },
      { type: "project", id: "p-atlas" },
      { type: "payslip", id: "ps-1" },
      { type: "timesheet", id: "ts-1" },
      { type: "leave", id: "l-1" },
    ];
    for (const viewer of [employee, contractor]) {
      expect(await find(viewer, everybodys)).toEqual({ calls: {}, found: [], rows: [] });
    }
    // The other profile's own page is not theirs either.
    expect((await find(contractor, [{ type: "my-payslip", id: "ps-1" }])).calls).toEqual({});
  });

  it("looks among the member's own records only, whoever's id is asked for", async () => {
    const { calls } = await find(employee, [
      { type: "my-payslip", id: "ps-of-somebody-else" },
      { type: "my-leave", id: "l-of-somebody-else" },
    ]);
    expect(calls.payslip?.[0]?.where).toMatchObject({ employeeMemberId: "m-emp" });
    expect(calls.leave?.[0]?.where).toMatchObject({ memberId: "m-emp" });
  });
});

describe("lookInside", () => {
  const member = {
    status: "ACTIVE",
    deletedAt: null as Date | null,
    currentProfile: "EMPLOYEE",
    payslips: [] as { id: string }[],
    timesheets: [] as { id: string }[],
    projectAssignments: [
      { active: false, projectId: "p-atlas" },
      { active: true, projectId: "p-atlas-old" },
    ],
  };

  async function look(viewer: SearchViewer, record: OpenableRecord, found: object | null) {
    const { db, calls } = fakeDb();
    const findFirst = vi.fn(async () => found);
    Object.assign(db.member, { findFirst });
    Object.assign(db.project, { findFirst });
    const { links, groups } = await lookInside({ viewer, locale: "en", t, record }, db);
    return { calls, findFirst, groups, links, kinds: links.map(({ kind }) => kind) };
  }

  it("lists a person's pages by profile, and their projects", async () => {
    const lena = { type: "person", id: "m-lena" } as const;
    const { links, kinds, groups } = await look(admin, lena, member);

    expect(kinds).toEqual(["overview", "edit", "rates", "payslips", "leave", "report"]);
    expect(links.map(({ href }) => href)).toEqual([
      "/admin/people/m-lena",
      "/admin/people?member=m-lena",
      "/admin/rates?member=m-lena",
      "/admin/payslips?employeeMemberId=m-lena",
      "/admin/leave?member=m-lena&hr=all",
      "/admin/reports?period=month&member=m-lena",
    ]);
    expect(groups).toEqual([expect.objectContaining({ type: "project", total: 2 })]);
    expect(groups[0]?.items.map(({ id, badge }) => [id, badge]).sort()).toEqual([
      // Still running, but no longer theirs.
      ["p-atlas", "inactive"],
      ["p-atlas-old", "archived"],
    ]);

    const asContractor = await look(admin, lena, { ...member, currentProfile: "CONTRACTOR" });
    expect(asContractor.kinds).toEqual(["overview", "edit", "rates", "timesheets", "report"]);
  });

  it("keeps the paperwork of a profile somebody no longer has", async () => {
    const { kinds } = await look(
      admin,
      { type: "person", id: "m-lena" },
      { ...member, timesheets: [{ id: "ts-1" }] },
    );
    expect(kinds).toContain("timesheets");
    expect(kinds).toContain("payslips");
  });

  it("leads from an archived person only to the pages that know them", async () => {
    const archived = {
      ...member,
      ...{ status: "DELETED", deletedAt: day("2026-06-01"), payslips: [{ id: "ps-1" }] },
      projectAssignments: [{ active: true, projectId: "p-atlas" }],
    };
    const { kinds, groups } = await look(admin, { type: "person", id: "m-gone" }, archived);

    expect(kinds).toEqual(["overview", "payslips"]);
    // The assignment was never ended, but nobody works on it any more.
    expect(groups[0]?.items).toEqual([
      expect.objectContaining({ id: "p-atlas", badge: "inactive" }),
    ]);
  });

  it("lists a project's pages and its people", async () => {
    const { links, groups } = await look(
      admin,
      { type: "project", id: "p-atlas" },
      {
        assignments: [
          { active: false, memberId: "m-lena" },
          // Assigned twice, once still running.
          { active: true, memberId: "m-lena" },
        ],
      },
    );

    expect(links.map(({ href }) => href)).toEqual([
      "/admin/projects?project=p-atlas",
      "/admin/reports?period=month&project=p-atlas",
    ]);
    expect(groups[0]?.items).toEqual([
      expect.objectContaining({ id: "m-lena", title: "Lena Varga", badge: undefined }),
    ]);
  });

  it("holds nothing for a member, and asks the database nothing", async () => {
    for (const viewer of [employee, contractor]) {
      for (const type of ["person", "project"] as const) {
        const result = await look(viewer, { type, id: "m-lena" }, member);
        expect(result).toMatchObject({ links: [], groups: [], calls: {} });
        expect(result.findFirst).not.toHaveBeenCalled();
      }
    }
  });

  it("holds nothing for a record that is gone", async () => {
    const { links, groups, findFirst } = await look(admin, { type: "person", id: "m-x" }, null);
    expect({ links, groups }).toEqual({ links: [], groups: [] });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "m-x", anonymizedAt: null },
      }),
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
